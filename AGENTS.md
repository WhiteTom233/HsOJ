# Web contributor workflow

Follow the workspace-level `AGENTS.md` for project-wide architecture and security requirements. Keep web-specific deployment notes in this repository and never add deployment credentials or CAPTCHA secrets to frontend files.

Use GPT-6 Luna (`gpt-6-luna`) for all implementation work, including code changes, fixes, refactors, and related tests or documentation. Use reasoning effort `medium` by default; choose `xhigh` for scoped investigation or design only when complex uncertainty justifies it. If Luna is unavailable, report the limitation instead of silently substituting another implementation model. The primary agent owns requirements, architecture, detailed work plans, independent diff review and verification, integration, commits, deployment, and reporting. Follow the workspace guide for bounded delegation and optional risk-based independent review.

## Interface Copy

Keep action labels, current state, and necessary feedback beside controls. Put permission requirements, defaults, and other explanatory details in the feature's documentation under `docs/`. See [User Access](docs/problems/edit.md#user-access).

## Delivery

- For every authorized change in this repository, complete the relevant validation, commit the task changes with `git -c user.name=Codex -c user.email=Codex@localhost commit ...`, and push them to the configured GitHub upstream before delivery.
- Verify the pushed commit is present on the remote and, for Pages changes, confirm the GitHub-connected Cloudflare Pages deployment completed.
- A sub-agent must not commit, push, or deploy unless the task owner explicitly delegates those steps. Never force-push, include unrelated changes, or expose credentials.
- A local static copy to Nginx port 81 does not publish the GitHub-connected Cloudflare Pages site.
- For a very small, style-only CSS change with no behavior, API, or data changes, skip the full test/CI suite and do not add tests. Perform local targeted checks, then commit and push. Do not wait for or inspect GitHub CI or Cloudflare deployment for this class of change. This exception does not apply to changes that affect behavior, security, APIs, or data; the general web delivery rule applies to material behavior work.
