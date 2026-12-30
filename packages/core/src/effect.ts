import {
  allocateSubscriberId,
  batch,
  beginTrack,
  cleanupSubscriberDeps,
  endBatch,
  endTrack,
  enqueueEffect,
  getActiveOwner,
  getCurrentScope as getGraphScope,
  NodeState,
  setActiveOwner,
  setCurrentScope,
  shouldRecompute,
  startBatch,
  untrack,
  type Link,
  type RunnableEffect,
  type ScopeLike,
} from './graph';
import type { EffectOptions, EffectScope, OnCleanup, StopHandle } from './type';

export function runAllAndCollectErrors(fns: (() => void)[], errors: unknown[]): void {
  for (let i = 0; i < fns.length; i++) {
    try {
      fns[i]();
    } catch (err) {
      errors.push(err);
    }
  }
}

export function rethrowCollected(errors: unknown[], message: string): void {
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, message);
}

class EffectNode implements RunnableEffect, ScopeLike {
  readonly kind = 'effect' as const;
  readonly id = allocateSubscriberId();
  readonly fn: (onCleanup: OnCleanup) => void;
  readonly scheduler?: (run: () => void) => void;
  readonly name?: string;
  readonly enclosingScope: ScopeLike | null;
  readonly stopHandle: StopHandle;

  state: NodeState = NodeState.DIRTY;
  running = false;
  disposed = false;
  queued = false;
  runId = 0;
  readonly activeSubscription = true;

  depsHead: Link | null = null;
  depsTail: Link | null = null;
  depsCursor: Link | null = null;
  needsCleanup = false;

  parentOwner: ScopeLike | null = null;
  private cleanups: (() => void)[] = [];
  private childDisposers: (() => void)[] = [];

  constructor(fn: (onCleanup: OnCleanup) => void, options?: EffectOptions) {
    this.fn = fn;
    this.scheduler = options?.scheduler;
    this.name = options?.name;
    const scope = options?.detached ? null : getGraphScope();
    this.enclosingScope = scope && scope.active ? scope : null;
    this.stopHandle = () => this.stop();
  }

  get active(): boolean {
    return !this.disposed;
  }

  addDisposer(stop: () => void): void {
    if (!this.disposed) {
      this.childDisposers.push(stop);
    }
  }

  removeDisposer(stop: () => void): void {
    if (this.disposed) return;
    const idx = this.childDisposers.indexOf(stop);
    if (idx !== -1) {
      this.childDisposers.splice(idx, 1);
    }
  }

  private readonly registerCleanup: OnCleanup = (cleanupFn) => {
    if (typeof cleanupFn !== 'function') return;
    if (this.disposed) {
      untrack(cleanupFn);
      return;
    }
    this.cleanups.push(cleanupFn);
  };

  notify(flag: NodeState.CHECK | NodeState.DIRTY): void {
    if (this.disposed) return;
    if (this.state < flag) {
      this.state = flag;
    }
    enqueueEffect(this);
  }

  flush(): void {
    if (this.disposed) return;
    if (this.scheduler) {
      this.scheduler(() => this.execute());
    } else {
      this.execute();
    }
  }

  execute(): void {
    if (this.disposed || this.running) return;
    if (!shouldRecompute(this)) return;

    const errors: unknown[] = [];
    try {
      this.runCleanups();
    } catch (err) {
      errors.push(err);
    }
    if (this.disposed) {
      rethrowCollected(errors, 'Multiple effect errors occurred.');
      return;
    }

    this.state = NodeState.CLEAN;
    try {
      batch(() => {
        const prevSub = beginTrack(this);
        const prevOwner = setActiveOwner(this);
        const scopeToRestore = this.enclosingScope && this.enclosingScope.active ? this.enclosingScope : null;
        const prevScope = setCurrentScope(scopeToRestore);
        try {
          this.fn(this.registerCleanup);
        } finally {
          setCurrentScope(prevScope);
          setActiveOwner(prevOwner);
          endTrack(this, prevSub);
        }
      });
    } catch (err) {
      errors.push(err);
    }
    rethrowCollected(errors, 'Effect cleanup and execution both threw.');
  }

  private runCleanups(): void {
    if (this.childDisposers.length === 0 && this.cleanups.length === 0) return;
    const children = this.childDisposers.splice(0, this.childDisposers.length);
    const userCleanups = this.cleanups.splice(0, this.cleanups.length);
    const errors: unknown[] = [];
    untrack(() => {
      runAllAndCollectErrors(children, errors);
      runAllAndCollectErrors(userCleanups, errors);
    });
    rethrowCollected(errors, 'Multiple effect cleanups threw.');
  }

  stop(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.queued = false;
    const owner = this.parentOwner;
    this.parentOwner = null;
    if (owner && owner.active && owner.removeDisposer) {
      owner.removeDisposer(this.stopHandle);
    }
    try {
      this.runCleanups();
    } finally {
      if (!this.running) {
        cleanupSubscriberDeps(this);
        this.state = NodeState.CLEAN;
      }
    }
  }
}

class EffectScopeImpl implements EffectScope, ScopeLike {
  active = true;
  private disposers: (() => void)[] = [];
  private scopes: EffectScopeImpl[] = [];
  private parentScope: EffectScopeImpl | null = null;
  private parentOwner: ScopeLike | null = null;
  private ownerDisposer: (() => void) | null = null;

  constructor(detached = false) {
    if (!detached) {
      const owner = getActiveOwner();
      if (owner !== null) {
        if (!owner.active) {
          this.active = false;
        } else if (owner instanceof EffectScopeImpl) {
          this.parentScope = owner;
          owner.scopes.push(this);
        } else {
          this.parentOwner = owner;
          this.ownerDisposer = () => this.stop();
          owner.addDisposer(this.ownerDisposer);
        }
      }
    }
  }

  addDisposer(stop: () => void): void {
    if (this.active) {
      this.disposers.push(stop);
    }
  }

  removeDisposer(stop: () => void): void {
    if (!this.active) return;
    const idx = this.disposers.indexOf(stop);
    if (idx !== -1) {
      this.disposers.splice(idx, 1);
    }
  }

  run<T>(fn: () => T): T | undefined {
    if (!this.active) return undefined;
    const prevScope = setCurrentScope(this);
    const prevOwner = setActiveOwner(this);
    try {
      return fn();
    } finally {
      setActiveOwner(prevOwner);
      setCurrentScope(prevScope);
    }
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;

    if (this.parentScope && this.parentScope.active) {
      const idx = this.parentScope.scopes.indexOf(this);
      if (idx !== -1) {
        this.parentScope.scopes.splice(idx, 1);
      }
    }
    this.parentScope = null;

    if (this.parentOwner && this.parentOwner.active && this.ownerDisposer && this.parentOwner.removeDisposer) {
      this.parentOwner.removeDisposer(this.ownerDisposer);
    }
    this.parentOwner = null;
    this.ownerDisposer = null;

    const errors: unknown[] = [];
    const childScopes = this.scopes.splice(0, this.scopes.length);
    for (let i = 0; i < childScopes.length; i++) {
      try {
        childScopes[i].stop();
      } catch (err) {
        errors.push(err);
      }
    }

    const list = this.disposers.splice(0, this.disposers.length);
    runAllAndCollectErrors(list, errors);
    rethrowCollected(errors, 'Multiple scope disposers threw.');
  }
}

/**
 * Runs a reactive side-effect immediately and automatically re-runs whenever tracked dependencies change.
 * Nested effects created synchronously inside `fn` are owned by the parent effect and disposed before re-runs.
 * Accepts an `onCleanup` registrar parameter and returns a `StopHandle` disposer.
 *
 * @example
 * ```ts
 * import { state, effect } from 'micro-reactive';
 *
 * const query = state('signals');
 * const stop = effect((onCleanup) => {
 *   const controller = new AbortController();
 *   onCleanup(() => controller.abort());
 *   void fetch(`/api?q=${query()}`, { signal: controller.signal });
 * });
 * stop();
 * ```
 *
 * @public
 */
export function effect(fn: (onCleanup: OnCleanup) => void, options?: EffectOptions): StopHandle {
  const owner = options?.detached ? null : getActiveOwner();
  if (owner !== null && !owner.active) {
    return () => {};
  }
  const node = new EffectNode(fn, options);
  if (owner !== null) {
    node.parentOwner = owner;
    owner.addDisposer(node.stopHandle);
  }
  // Batch the first run so writes inside it flush after the effect finishes (no re-entrancy)
  startBatch();
  try {
    node.execute();
  } catch (err) {
    node.stop();
    try {
      endBatch();
    } catch {
      /* original error wins */
    }
    throw err;
  }
  endBatch();
  return node.stopHandle;
}

/**
 * Creates an `EffectScope` object capable of capturing and collectively disposing reactive effects and watchers.
 *
 * @example
 * ```ts
 * const scope = effectScope();
 * scope.run(() => {
 *   effect(() => console.log(count()));
 * });
 * scope.stop(); // disposes all effects and watchers created inside scope.run()
 * ```
 *
 * @public
 */
export function effectScope(detached = false): EffectScope {
  return new EffectScopeImpl(detached);
}

/**
 * Returns the currently active `EffectScope`, if any.
 *
 * @public
 */
export function getCurrentScope(): EffectScope | null {
  const scope = getGraphScope() as EffectScope | null;
  return scope && scope.active ? scope : null;
}

/**
 * Registers a disposal callback on the currently active `EffectScope` (or enclosing `effect`).
 *
 * @public
 */
export function onScopeDispose(fn: () => void, failSilently = false): void {
  const owner = getActiveOwner();
  if (owner && owner.active) {
    owner.addDisposer(fn);
  } else if (!failSilently) {
    throw new Error('onScopeDispose() must be called inside an active effectScope.');
  }
}
