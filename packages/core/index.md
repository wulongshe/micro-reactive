---
layout: home

hero:
  name: "Micro Reactive"
  text: "Callable Path-Lens Proxy & Push-Pull Signal Graph"
  tagline: "Zero-dependency fine-grained reactive state with seamless React, Vue 3, and SolidJS bindings"
  actions:
    - theme: brand
      text: API Reference
      link: /API
    - theme: alt
      text: AI & MCP Guide
      link: /ai

features:
  - title: Unified Callable Lens
    details: Read with `s()`, write with `s(next)` or `s(prev => next)` — uniform ergonomics across primitives, nested objects, and arrays without `.value`.
  - title: Arbitrary Destructuring
    details: Freely destructure nested properties (`const { name, ...rest } = app.user`) or array items (`const [first] = list`) without losing reactivity.
  - title: Spine Copy-on-Write
    details: Deep mutations automatically produce structurally shared immutable snapshots upward, working out-of-the-box with React Concurrent Mode.
  - title: Official Zero-Hack Adapters
    details: First-party `@micro-reactive/react`, `@micro-reactive/vue`, and `@micro-reactive/solid` packages with automatic lifecycle cleanup and SSR safety.
---
