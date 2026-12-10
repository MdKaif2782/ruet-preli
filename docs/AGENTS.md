# AGENTS.md — Git & Development Rules

## 1. Development Workflow

This is a fast-paced hackathon project. Prioritize rapid implementation, functional software, and incremental delivery.

- Work directly on the `main` branch.
- Do not create feature branches or pull requests.
- Commit frequently after completing each meaningful task or subtask.
- Do not wait until an entire feature is completed to commit.
- Every commit should represent a coherent, working change.
- Run relevant type checks and tests before committing.
- Never overwrite or revert another contributor's changes without authorization.

## 2. Commit Convention

Follow Conventional Commits:

- `feat:` — New functionality
- `fix:` — Bug fixes
- `refactor:` — Code restructuring
- `chore:` — Configuration and maintenance
- `docs:` — Documentation
- `test:` — Tests
- `perf:` — Performance improvements
- `ci:` — Deployment and CI/CD changes

Use concise, descriptive commit messages.

Examples:

```bash
git commit -m "feat(api): implement health endpoint"
git commit -m "feat(storage): configure R2 bindings"
git commit -m "fix(db): handle connection failures"
git commit -m "chore(git): update ignored files"
```

Avoid vague messages such as `update`, `changes`, or `working`.

## 3. AI Co-Authorship

Every AI-assisted commit must include a `Co-authored-by` trailer identifying the actual assisting agent.

For Codex:

```bash
git commit -m "feat(api): implement readiness check" \
  -m "Co-authored-by: Codex <codex@openai.com>"
```

Other agents should use their respective identities. Do not attribute work to agents that did not participate.

Preserve the configured human Git author. Never modify global Git identity settings.

## 4. Continuous Git Hygiene

Maintaining `.gitignore` is an ongoing responsibility for every agent, not a one-time setup task.

Whenever introducing a dependency, framework, tool, cache, or generated artifact, review and update `.gitignore` accordingly.

Ensure the following are excluded:

```gitignore
# Secrets
.env
.env.*
!.env.example
.dev.vars
.dev.vars.*
!.dev.vars.example
*.pem
*.key

# Dependencies
node_modules/

# Build outputs
dist/
build/
.next/
out/
coverage/

# Cloudflare local state
.wrangler/

# Logs and temporary files
*.log
.cache/
.tmp/
tmp/

# OS and editor artifacts
.DS_Store
Thumbs.db
.idea/
```

Never ignore required source code, lockfiles, database migrations, deployment scripts, or infrastructure configuration.

Check staged files for credentials and unintended artifacts before every commit. Remember that `.gitignore` does not protect already tracked files.

## 5. Synchronization

When a remote repository is configured:

- Synchronize with remote `main` before starting new work.
- Push completed commits frequently.
- Preserve other contributors' changes.
- Never force-push or perform destructive Git operations.
- Resolve straightforward conflicts safely; stop if resolution risks losing another contributor's work.

## 6. Autonomous Execution

All agents must follow this cycle:

1. Inspect repository status.
2. Select the next meaningful task.
3. Implement the change.
4. Update `.gitignore` when necessary.
5. Run relevant validation.
6. Review and stage only intended changes.
7. Commit with proper AI co-authorship.
8. Push to `main`.
9. Continue to the next task.

Do not request approval for routine implementation, commits, pushes, or non-destructive repository maintenance.

Prefer small, frequent, validated commits over large, infrequent commits.

**Build fast. Commit often. Keep main functional. Keep secrets out.**