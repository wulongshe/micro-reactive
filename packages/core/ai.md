# AI, Agent Skills & MCP Integration

`micro-reactive` V3 provides first-class machine-readable documentation, installable Agent Skills, and zero-config MCP endpoints so AI coding assistants generate idiomatic V3 code without hallucinating removed V2 APIs.

## 1. Install Official Agent Skill (`SKILL.md`)

Install the `micro-reactive` skill into Claude Code, Cursor, Antigravity, Windsurf, or Codex with a single command:

```bash
npx skills add wulongshe/micro-reactive
```

Source file: [`skills/micro-reactive/SKILL.md`](https://github.com/wulongshe/micro-reactive/blob/master/skills/micro-reactive/SKILL.md)

## 2. `llms.txt` & `llms-full.txt`

Follows the [llmstxt.org](https://llmstxt.org/) specification and is bundled inside the `micro-reactive` npm package (`node_modules/micro-reactive/llms-full.txt`) as well as published on the docs site and GitHub:

- **Concise Index (`llms.txt`)**: <https://wulongshe.github.io/micro-reactive/llms.txt> (GitHub raw: <https://raw.githubusercontent.com/wulongshe/micro-reactive/master/llms.txt>)
- **Full Single-File Reference (`llms-full.txt`)**: <https://wulongshe.github.io/micro-reactive/llms-full.txt> (GitHub raw: <https://raw.githubusercontent.com/wulongshe/micro-reactive/master/llms-full.txt>)

## 3. Remote MCP Server (GitMCP & Context7)

- **GitMCP (Zero-Config Remote MCP)**:
  Add `https://gitmcp.io/wulongshe/micro-reactive` to your MCP client configuration:
  ```json
  {
    "mcpServers": {
      "micro-reactive": {
        "url": "https://gitmcp.io/wulongshe/micro-reactive"
      }
    }
  }
  ```
- **Context7**: Ask your assistant to look up `micro-reactive` V3 docs via Context7 (`use context7 for wulongshe/micro-reactive`).

## 4. Scaffolded `AGENTS.md`

Every project initialized with `npx micro-reactive-cli create <app>` automatically includes a framework-tailored `AGENTS.md` file covering V3 callable lens syntax (`user.name()`, `fnState(() => fn)`, `patch()`) and host framework hooks (`useValue`, `useMicroRef`, `fromMicro`).
