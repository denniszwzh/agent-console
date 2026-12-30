"""Run from the repository root: python -m unittest discover -s tests/scripts -p "test_*.py" """
import importlib.util
import tomllib
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CONFIG = tomllib.loads((ROOT / ".worktree-flow.toml").read_text(encoding="utf-8"))
_spec = importlib.util.spec_from_file_location("worktree_flow_plugin", ROOT / CONFIG["plugin"])
plugin = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(plugin)

DOCS = "npx vitest run tests/cli/docs.test.ts"
OWN = 'python -m unittest discover -s tests/scripts -p "test_*.py"'
THEMES = "look at the change on a trial panel, in the light and the dark theme"
REMOTE = "try the remote entry on a trial panel"
CLI = "try it with the real CLI (spends tokens: ask the owner first)"

BUILD = "nothing changes until npm run build runs in the folder the panel is installed from"
INSTALL = "nothing changes until npm install (it also builds) runs in the folder the panel is installed from"
HOOKS = "the build switches the hooks of running sessions to the new code at once, before any restart"
PAGE = "the build replaces the page at once: reload open browser tabs"
RESTART = "restart the panel after the build"
TRUST = "if the installed hook commands changed: run agent-console install, then trust them in Codex with /hooks"
KIT = "agent-console client-kit uses the new client scripts at once; remote clients need a new kit to get them"
LOGIN = "an existing start-at-login entry changes only when agent-console setup --autostart runs again"
NONE = "not affected"

CASES = {
    "docs": (["README.md", "docs/panel.md"], [DOCS], [NONE]),
    "plugin": ([".worktree-flow.toml"], [OWN], [NONE]),
    "tests": (["tests/server/store.test.ts"], ["npm test"], [NONE]),
    "script": (["scripts/install.ps1"], ["npm test"], [NONE]),
    "panel": (["src/web/App.tsx"], ["npm run build", "npm test", THEMES], [BUILD, PAGE]),
    "hook": (["src/hooks/claude-stop.ts"], ["npm run build", "npm test", CLI], [BUILD, HOOKS]),
    "hook helper on the server side": (["src/server/paths.ts"], ["npm run build", "npm test"], [BUILD, HOOKS, RESTART]),
    "drawing rules": (["src/shared/drawing.ts"], ["npm run build", "npm test", THEMES, CLI], [BUILD, HOOKS, PAGE, RESTART]),
    "hook installer": (["src/cli/install.ts"], ["npm run build", "npm test", CLI], [BUILD, TRUST]),
    "hook launcher": (["src/server/hook-launcher.ts"], ["npm run build", "npm test", CLI], [BUILD, RESTART, TRUST]),
    "hook install checks": (["src/cli/install-checks.ts"], ["npm run build", "npm test", CLI], [BUILD, TRUST]),
    "fork arguments": (["src/agents/codex.ts"], ["npm run build", "npm test", CLI], [BUILD, RESTART]),
    "fork prompts": (["src/server/prompts.ts"], ["npm run build", "npm test", CLI], [BUILD, RESTART]),
    "server": (["src/server/threads.ts"], ["npm run build", "npm test"], [BUILD, RESTART]),
    "server entry": (["src/server/app.ts"], ["npm run build", "npm test", THEMES, REMOTE], [BUILD, RESTART]),
    "remote entry": (["src/server/remote/tls.ts"], ["npm run build", "npm test", REMOTE], [BUILD, RESTART]),
    "recovery": (["src/server/reconcile/turns.ts"], ["npm run build", "npm test", "npm run test:stress"], [BUILD, RESTART]),
    "recovery helper": (["src/server/supersede.ts"], ["npm run build", "npm test", "npm run test:stress"], [BUILD, RESTART]),
    "server compiler settings": (["tsconfig.json"], ["npm run build", "npm test"], [BUILD, HOOKS, RESTART]),
    "client scripts": (["scripts/client/setup-client.sh"], ["npm test"], [KIT]),
    "start at login": (["src/cli/autostart.ts"], ["npm run build", "npm test"], [BUILD, LOGIN]),
    "lock file": (["package-lock.json"], ["npm ci, before everything else", "npm run build", "npm test", THEMES],
                  [INSTALL, PAGE, RESTART]),
}


class PluginTest(unittest.TestCase):
    def test_cases(self):
        for name, (paths, checks, impact) in CASES.items():
            with self.subTest(name):
                self.assertEqual(plugin.test_suites(paths, ROOT), [f"To check: {c}" for c in checks])
                self.assertEqual(plugin.impact(paths), [f"Owner's panel: {i}" for i in impact])

    def test_mixed_paths_ask_for_the_full_suite_once(self):
        lines = plugin.test_suites(["docs/panel.md", "src/web/App.tsx", "src/web/api.ts"], ROOT)
        self.assertEqual(lines, [f"To check: {c}" for c in ("npm run build", "npm test", THEMES)])

    def test_finish_points_to_the_cleanup_steps(self):
        self.assertIn("docs/dev/feature-flow.md, section 3 step 8", plugin.after_finish_lines()[0])
        flow = (ROOT / "docs/dev/feature-flow.md").read_text(encoding="utf-8")
        step = flow.split("## 3. ")[1].split("\n8. ")[1].split("\n### ")[0]
        self.assertIn("orca worktree rm", step)
        self.assertIn("--force-with-lease", step)

    def test_every_listed_path_exists(self):
        listed = {p for name, value in vars(plugin).items() if name.isupper() for p in value}
        self.assertEqual([p for p in sorted(listed) if not (ROOT / p).exists()], [])


if __name__ == "__main__":
    unittest.main()
