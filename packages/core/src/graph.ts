/**
 * Push-Pull Doubly-Linked Dependency Graph & Batch Scheduler.
 *
 * Guarantees:
 * - Glitch-free topological evaluation (diamond dependencies compute at most once per batch)
 * - Lazy computed memoization with automatic GC when unsubscribed (`subCount === 0`)
 * - O(1) steady-state dependency reuse, O(N) first-run tracking, and zero post-run source retention
 * - Self-trigger cycle detection and hierarchical effect/scope ownership
 */

export const enum NodeState {
  CLEAN = 0,
  CHECK = 1,
  DIRTY = 2,
}

export interface Link {
  dep: SourceNode;
  sub: SubscriberNode;
  version: number;
  runId: number;
  /** Whether this link is currently attached to `dep.subsHead..subsTail` */
  attached: boolean;
  prevDep: Link | null;
  nextDep: Link | null;
  prevSub: Link | null;
  nextSub: Link | null;
  /** Stack pointer restoring outer active link on `dep._activeLink` during nested evaluations */
  _prevActiveLink: Link | null;
}

export interface SourceNode {
  readonly kind: 'state' | 'computed';
  readonly writable?: boolean;
  readonly equals?: (prev: any, next: any) => boolean;
  subsHead: Link | null;
  subsTail: Link | null;
  subCount: number;
  version: number;
  /** Stack-scoped active Link for the currently executing subscriber (always `null` at rest) */
  _activeLink: Link | null;
  /** Read current value WITHOUT tracking */
  peek(): any;
  /** Read current value WITH tracking */
  read(): any;
  /** Write next value or updater when `writable` is true */
  write?(arg: any): any;
  /** Optional custom partial patch handler (used by composition setup stores) */
  patch?(arg: any): any;
  /** Marks a synthetic store snapshot node so `isComputed(setupStore)` returns `false` */
  isStoreRoot?: boolean;
  /** For computed nodes: refresh cached value & version if dirty/check */
  refresh?(): void;
  /** Hook fired when `subCount` changes between 0 and >0 */
  onSubCountChange?(subCount: number): void;
}

export interface SubscriberNode {
  readonly kind: 'computed' | 'effect';
  readonly id: number;
  state: NodeState;
  running: boolean;
  disposed: boolean;
  runId: number;
  /** Whether this subscriber should actively attach its dep links into upstream `dep.subs` */
  activeSubscription: boolean;
  depsHead: Link | null;
  depsTail: Link | null;
  depsCursor: Link | null;
  needsCleanup: boolean;
  notify(flag: NodeState.CHECK | NodeState.DIRTY): void;
}

export interface RunnableEffect extends SubscriberNode {
  readonly kind: 'effect';
  queued: boolean;
  flush(): void;
}

export interface ScopeLike {
  readonly active: boolean;
  addDisposer(stop: () => void): void;
  removeDisposer?(stop: () => void): void;
}

let nextSubscriberId = 1;
let globalRunId = 1;
let globalWriteEpoch = 0;

let activeSub: SubscriberNode | null = null;
let activeScope: ScopeLike | null = null;
let activeOwner: ScopeLike | null = null;
let batchDepth = 0;
let isFlushing = false;

const MAX_FLUSH_ITERATIONS = 100;
const effectQueue: RunnableEffect[] = [];
const externalBatchers = new Set<(run: () => void) => void>();

/**
 * Registers an external framework batch wrapper (e.g. SolidJS `batch`) around each reactive flush wave
 * so multiple bridged signal updates coalesce into a single downstream framework commit.
 *
 * @public
 */
export function registerBatcher(batcher: (run: () => void) => void): () => void {
  externalBatchers.add(batcher);
  return () => {
    externalBatchers.delete(batcher);
  };
}

function runWithExternalBatchers(fn: () => void): void {
  if (externalBatchers.size === 0) {
    fn();
    return;
  }
  let wrapped = fn;
  for (const batcher of externalBatchers) {
    const next = wrapped;
    wrapped = () => batcher(next);
  }
  wrapped();
}

export function allocateSubscriberId(): number {
  return nextSubscriberId++;
}

export function getGlobalWriteEpoch(): number {
  return globalWriteEpoch;
}

export function bumpGlobalWriteEpoch(): void {
  globalWriteEpoch++;
}

export function getCurrentScope(): ScopeLike | null {
  return activeScope;
}

export function setCurrentScope(scope: ScopeLike | null): ScopeLike | null {
  const prev = activeScope;
  activeScope = scope;
  return prev;
}

export function getActiveOwner(): ScopeLike | null {
  return activeOwner;
}

export function setActiveOwner(owner: ScopeLike | null): ScopeLike | null {
  const prev = activeOwner;
  activeOwner = owner;
  return prev;
}

export function setActiveSub(sub: SubscriberNode | null): SubscriberNode | null {
  const prev = activeSub;
  activeSub = sub;
  return prev;
}

/**
 * Executes `fn` without collecting any reactive dependencies.
 *
 * @example
 * ```ts
 * effect(() => {
 *   const current = count();
 *   const silent = untrack(() => otherState());
 *   console.log(current, silent);
 * });
 * ```
 *
 * @public
 */
export function untrack<T>(fn: () => T): T {
  const prev = activeSub;
  activeSub = null;
  try {
    return fn();
  } finally {
    activeSub = prev;
  }
}

/**
 * Batches multiple state updates into a single topological effect flush.
 *
 * @example
 * ```ts
 * batch(() => {
 *   user.firstName('Grace');
 *   user.lastName('Hopper');
 * }); // downstream effects run only once
 * ```
 *
 * @public
 */
export function batch<T>(fn: () => T): T {
  startBatch();
  let result: T;
  try {
    result = fn();
  } catch (err) {
    // Preserve the original error even if flushing queued effects also throws
    try {
      endBatch();
    } catch {
      /* original error wins */
    }
    throw err;
  }
  endBatch();
  return result;
}

export function startBatch(): void {
  batchDepth++;
}

export function endBatch(): void {
  batchDepth--;
  if (batchDepth === 0 && !isFlushing && effectQueue.length > 0) {
    flushEffects();
  }
}

export function enqueueEffect(effect: RunnableEffect): void {
  if (!effect.queued && !effect.disposed) {
    effect.queued = true;
    effectQueue.push(effect);
    if (batchDepth === 0 && !isFlushing) {
      flushEffects();
    }
  }
}

function flushEffects(): void {
  const prevSub = activeSub;
  activeSub = null;
  isFlushing = true;
  let iterations = 0;
  const errors: unknown[] = [];
  try {
    while (effectQueue.length > 0) {
      if (++iterations > MAX_FLUSH_ITERATIONS) {
        // Drain remaining queued flags so future unrelated updates aren't wedged
        for (let i = 0; i < effectQueue.length; i++) {
          effectQueue[i].queued = false;
        }
        effectQueue.length = 0;
        throw new Error('Maximum reactive effect update depth exceeded (possible infinite self-trigger loop).');
      }

      // Sort current wave by creation ID so parent/outer effects always execute before child/inner effects
      if (effectQueue.length > 1) {
        effectQueue.sort((a, b) => a.id - b.id);
      }

      const wave = effectQueue.splice(0, effectQueue.length);
      let cursor = 0;
      try {
        runWithExternalBatchers(() => {
          for (; cursor < wave.length; cursor++) {
            const eff = wave[cursor];
            eff.queued = false;
            if (!eff.disposed) {
              // A throwing effect must not wedge the remaining members of the wave
              try {
                eff.flush();
              } catch (err) {
                errors.push(err);
              }
            }
          }
        });
      } catch (err) {
        // Collect external batcher exit/entry errors so queued wave 2+ effects still drain cleanly
        errors.push(err);
      } finally {
        for (; cursor < wave.length; cursor++) {
          wave[cursor].queued = false;
        }
      }
    }
  } finally {
    if (effectQueue.length > 0) {
      for (let i = 0; i < effectQueue.length; i++) {
        effectQueue[i].queued = false;
      }
      effectQueue.length = 0;
    }
    activeSub = prevSub;
    isFlushing = false;
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) {
    throw new AggregateError(errors, `${errors.length} reactive effects threw during flush.`);
  }
}

/**
 * Attaches `link` into `link.dep.subsHead..subsTail` if not already attached.
 */
export function attachLinkToSource(link: Link): void {
  if (link.attached) return;
  const dep = link.dep;
  link.attached = true;
  link.prevSub = dep.subsTail;
  link.nextSub = null;
  if (dep.subsTail) {
    dep.subsTail.nextSub = link;
  } else {
    dep.subsHead = link;
  }
  dep.subsTail = link;
  const prevCount = dep.subCount;
  dep.subCount = prevCount + 1;
  if (prevCount === 0 && dep.onSubCountChange) {
    dep.onSubCountChange(1);
  }
}

/**
 * Detaches `link` from `link.dep.subsHead..subsTail` if currently attached.
 */
export function detachLinkFromSource(link: Link): void {
  if (!link.attached) return;
  const dep = link.dep;
  link.attached = false;
  const prev = link.prevSub;
  const next = link.nextSub;
  if (prev) {
    prev.nextSub = next;
  } else {
    dep.subsHead = next;
  }
  if (next) {
    next.prevSub = prev;
  } else {
    dep.subsTail = prev;
  }
  link.prevSub = null;
  link.nextSub = null;
  const nextCount = dep.subCount - 1;
  dep.subCount = nextCount;
  if (nextCount === 0 && dep.onSubCountChange) {
    dep.onSubCountChange(0);
  }
}

/**
 * Completely removes `link` from both `dep.subs` and `sub.deps`.
 */
function removeLink(link: Link): void {
  detachLinkFromSource(link);
  const sub = link.sub;
  const prev = link.prevDep;
  const next = link.nextDep;
  if (prev) {
    prev.nextDep = next;
  } else {
    sub.depsHead = next;
  }
  if (next) {
    next.prevDep = prev;
  } else {
    sub.depsTail = prev;
  }
  link.prevDep = null;
  link.nextDep = null;
}

/**
 * Clears all upstream dependency links owned by `sub`.
 */
export function cleanupSubscriberDeps(sub: SubscriberNode): void {
  let link = sub.depsHead;
  while (link !== null) {
    const next = link.nextDep;
    if (link.dep._activeLink === link) {
      link.dep._activeLink = link._prevActiveLink;
    }
    detachLinkFromSource(link);
    link.prevDep = null;
    link.nextDep = null;
    link._prevActiveLink = null;
    link = next;
  }
  sub.depsHead = null;
  sub.depsTail = null;
  sub.depsCursor = null;
}

/**
 * Prepares `sub` before evaluating its tracking function.
 */
export function beginTrack(sub: SubscriberNode): SubscriberNode | null {
  sub.runId = ++globalRunId;
  sub.depsCursor = sub.depsHead;
  sub.needsCleanup = false;
  sub.running = true;
  const prev = activeSub;
  activeSub = sub;
  return prev;
}

/**
 * Finishes tracking for `sub`, prunes stale branch dependencies, and pops stack-scoped `_activeLink`s.
 */
export function endTrack(sub: SubscriberNode, prevSub: SubscriberNode | null): void {
  activeSub = prevSub;
  sub.running = false;

  // All visited links in this evaluation sit strictly before `sub.depsCursor` in chronological read order;
  // any remaining links from `sub.depsCursor..sub.depsTail` are unvisited stale branch dependencies.
  let tail = sub.depsCursor;
  while (tail !== null) {
    const next = tail.nextDep;
    removeLink(tail);
    tail = next;
  }
  sub.depsCursor = null;
  sub.needsCleanup = false;

  // Pop all visited links from `dep._activeLink` so sources retain zero references at rest
  let visited = sub.depsHead;
  while (visited !== null) {
    visited.dep._activeLink = visited._prevActiveLink;
    visited._prevActiveLink = null;
    visited = visited.nextDep;
  }

  // If `sub` disposed itself mid-execution (e.g. `watch(..., { once: true })` or self-stopping effect),
  // detach all upstream links now that `_activeLink` stack pointers have been restored in LIFO order.
  if (sub.disposed) {
    cleanupSubscriberDeps(sub);
    sub.state = NodeState.CLEAN;
  }
}

/**
 * Inserts `link` immediately before `cursor` in `sub.depsHead..sub.depsTail`.
 */
function insertLinkBeforeCursor(sub: SubscriberNode, link: Link, cursor: Link): void {
  const cursorPrev = cursor.prevDep;
  link.prevDep = cursorPrev;
  link.nextDep = cursor;
  cursor.prevDep = link;
  if (cursorPrev !== null) {
    cursorPrev.nextDep = link;
  } else {
    sub.depsHead = link;
  }
}

/**
 * Records `dep` as a dependency of the currently executing `activeSub` (if any).
 */
export function trackSource(dep: SourceNode): void {
  const sub = activeSub;
  if (sub === null || sub.disposed) return;

  // 1. O(1) duplicate read check in the current evaluation (handles nested computed evaluations too)
  const active = dep._activeLink;
  if (active !== null && active.sub === sub) {
    return;
  }

  const runId = sub.runId;
  const cursor = sub.depsCursor;

  // 2. O(1) sequential link reuse when read order matches previous evaluation
  if (cursor !== null) {
    if (cursor.dep === dep) {
      cursor.runId = runId;
      cursor.version = dep.version;
      if (sub.activeSubscription && !cursor.attached) {
        attachLinkToSource(cursor);
      }
      cursor._prevActiveLink = active;
      dep._activeLink = cursor;
      sub.depsCursor = cursor.nextDep;
      return;
    }

    // 3. Out-of-order check: splice matching link before `cursor` so `depsHead..depsTail`
    // always reflects exact chronological evaluation order (and converges to O(1) on next run).
    let scan = cursor.nextDep;
    while (scan !== null) {
      if (scan.dep === dep) {
        const scanPrev = scan.prevDep!;
        const scanNext = scan.nextDep;
        scanPrev.nextDep = scanNext;
        if (scanNext !== null) {
          scanNext.prevDep = scanPrev;
        } else {
          sub.depsTail = scanPrev;
        }
        insertLinkBeforeCursor(sub, scan, cursor);

        scan.runId = runId;
        scan.version = dep.version;
        if (sub.activeSubscription && !scan.attached) {
          attachLinkToSource(scan);
        }
        scan._prevActiveLink = active;
        dep._activeLink = scan;
        return;
      }
      scan = scan.nextDep;
    }
  }

  // 4. Brand new dependency edge (inserted before `cursor` if unvisited old links remain, else appended)
  const link: Link = {
    dep,
    sub,
    version: dep.version,
    runId,
    attached: false,
    prevDep: null,
    nextDep: null,
    prevSub: null,
    nextSub: null,
    _prevActiveLink: active,
  };

  if (cursor !== null) {
    insertLinkBeforeCursor(sub, link, cursor);
  } else {
    link.prevDep = sub.depsTail;
    if (sub.depsTail) {
      sub.depsTail.nextDep = link;
    } else {
      sub.depsHead = link;
    }
    sub.depsTail = link;
  }

  if (sub.activeSubscription) {
    attachLinkToSource(link);
  }
  dep._activeLink = link;
}

/**
 * Push notification from a `SourceNode` that directly changed value (`version` already incremented).
 */
export function notifySourceSubscribers(source: SourceNode, flag: NodeState.CHECK | NodeState.DIRTY): void {
  let link = source.subsHead;
  while (link !== null) {
    const next = link.nextSub;
    link.sub.notify(flag);
    link = next;
  }
}

/**
 * Pull verification: checks whether `sub` actually needs to re-evaluate.
 * Refreshes any upstream `ComputedNode`s and compares dependency versions.
 */
export function shouldRecompute(sub: SubscriberNode): boolean {
  if (sub.state === NodeState.CLEAN) return false;
  if (sub.state === NodeState.DIRTY) return true;

  // sub.state === NodeState.CHECK: inspect upstream dependencies in order
  let link = sub.depsHead;
  while (link !== null) {
    const dep = link.dep;
    if (dep.refresh) {
      try {
        dep.refresh();
      } catch {
        sub.state = NodeState.DIRTY;
        return true;
      }
    }
    // Refreshing `dep` may have marked `sub.state = NodeState.DIRTY` or bumped `dep.version`
    if ((sub.state as NodeState) === NodeState.DIRTY || dep.version !== link.version) {
      sub.state = NodeState.DIRTY;
      return true;
    }
    link = link.nextDep;
  }

  sub.state = NodeState.CLEAN;
  return false;
}
