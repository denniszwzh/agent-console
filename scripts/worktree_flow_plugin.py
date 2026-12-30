"""worktree-flow plugin: what to check before a merge, and what the merge means for the panel the owner runs.

`wtflow.py check` prints both lists; they are advice derived from the changed paths, nothing here runs a check.
docs/dev/feature-flow.md explains how to do each check. Python standard library only.
Test: python -m unittest discover -s tests/scripts -p "test_*.py"
"""
from __future__ import annotations

from pathlib import Path

PLUGIN_FILES = (".worktree-flow.toml", "scripts/worktree_flow_plugin.py", "tests/scripts/test_worktree_flow_plugin.py")
PACKAGE_FILES = ("package.json", "package-lock.json")
BUILD_FILES = PACKAGE_FILES + ("tsconfig.json", "tsconfig.web.json", "vite.config.ts")

# Start-up, recovery and transcript reading: what the stress test covers.
STARTUP = (
    "src/server/reconcile/", "src/server/activity.ts", "src/server/activity-recovery.ts", "src/server/jsonl.ts",
    "src/server/main.ts", "src/server/project.ts", "src/server/prompt-backfill.ts", "src/server/rollout.ts",
    "src/server/session-meta.ts", "src/server/session-queue.ts", "src/server/snapshot.ts", "src/server/store.ts",
    "src/server/supersede.ts", "src/server/transcript.ts", "src/server/turn-bounds.ts", "src/server/turn-files.ts",
    "src/server/turn-prompts.ts", "src/server/worktree-registry.ts", "tests/stress/", "vitest.stress.config.ts",
)
# Behaviour that only a real Claude Code or Codex CLI can prove.
HOOK_INSTALL = ("src/cli/install.ts", "src/cli/install-checks.ts", "src/cli/settings-merge.ts", "src/server/hook-launcher.ts")
REAL_CLI = ("src/hooks/", "src/agents/", "src/server/prompts.ts", "src/shared/drawing.ts") + HOOK_INSTALL
# Everything a hook process loads: it runs from dist/ as soon as that is rebuilt.
HOOK_CODE = ("src/hooks/", "src/agents/guard.ts", "src/server/paths.ts", "src/shared/drawing.ts", "tsconfig.json")
# What the built page is made of. app.ts serves it (with its security policy) and holds the remote sign-in checks.
PAGE = ("src/web/", "src/shared/", "tsconfig.web.json", "vite.config.ts") + PACKAGE_FILES
PANEL = PAGE + ("src/server/app.ts", "src/server/svg-frame.ts")
REMOTE = ("src/server/remote/", "src/server/app.ts")
# Loaded by the running server, so a restart is needed. launch.ts and main.ts of the CLI start it.
SERVER = ("src/server/", "src/agents/", "src/shared/", "src/cli/launch.ts", "src/cli/main.ts", "tsconfig.json") + PACKAGE_FILES


def _touches(paths: list[str], areas: tuple[str, ...]) -> bool:
    return any(p.startswith(a) if a.endswith("/") else p == a for p in paths for a in areas)


def _is_doc(path: str) -> bool:
    return path.startswith("docs/") or ("/" not in path and path.endswith(".md")) or path == "LICENSE"


def test_suites(paths: list[str], root: Path) -> list[str]:
    rest = [p for p in paths if not _is_doc(p) and p not in PLUGIN_FILES]
    checks = []
    if _touches(paths, PACKAGE_FILES):
        checks.append("npm ci, before everything else")
    if _touches(rest, ("src/",) + BUILD_FILES):
        checks.append("npm run build")
    if rest:
        checks.append("npm test")
    elif any(_is_doc(p) for p in paths):
        checks.append("npx vitest run tests/cli/docs.test.ts")
    if _touches(paths, PLUGIN_FILES):
        checks.append('python -m unittest discover -s tests/scripts -p "test_*.py"')
    if _touches(paths, STARTUP):
        checks.append("npm run test:stress")
    if _touches(paths, PANEL):
        checks.append("look at the change on a trial panel, in the light and the dark theme")
    if _touches(paths, REMOTE):
        checks.append("try the remote entry on a trial panel")
    if _touches(paths, REAL_CLI):
        checks.append("try it with the real CLI (spends tokens: ask the owner first)")
    return [f"To check: {c}" for c in checks]


def impact(paths: list[str]) -> list[str]:
    lines = []
    if _touches(paths, ("src/",) + BUILD_FILES):
        lines += _build_impact(paths)
    if _touches(paths, ("scripts/client/",)):
        lines.append("agent-console client-kit uses the new client scripts at once; remote clients need a new kit to get them")
    return [f"Owner's panel: {line}" for line in lines or ["not affected"]]


def _build_impact(paths: list[str]) -> list[str]:
    install = "npm install (it also builds)" if _touches(paths, PACKAGE_FILES) else "npm run build"
    lines = [f"nothing changes until {install} runs in the folder the panel is installed from"]
    if _touches(paths, HOOK_CODE):
        lines.append("the build switches the hooks of running sessions to the new code at once, before any restart")
    if _touches(paths, PAGE):
        lines.append("the build replaces the page at once: reload open browser tabs")
    if _touches(paths, SERVER):
        lines.append("restart the panel after the build")
    if _touches(paths, HOOK_INSTALL):
        lines.append("if the installed hook commands changed: run agent-console install, then trust them in Codex with /hooks")
    if _touches(paths, ("src/cli/autostart.ts",)):
        lines.append("an existing start-at-login entry changes only when agent-console setup --autostart runs again")
    return lines


def after_finish_lines() -> list[str]:
    return ["docs/dev/feature-flow.md, section 3 step 8, says how to remove this folder and, if it was merged, the branch on GitHub."]
