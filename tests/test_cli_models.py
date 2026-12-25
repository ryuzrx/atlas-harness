"""CLI model catalogs expose only selectable model metadata."""
import asyncio
import json

import pytest

from atlas.providers import ProviderError
from atlas.providers.cli_agents import ClaudeCodeProvider, CodexProvider, HermesProvider


def provider(cls, config=None):
    return cls({"id": "demo", "name": "Demo", "enabled": 1, "config": config or {}})


def test_codex_catalog_hides_internal_entries_and_private_fields(tmp_path, monkeypatch):
    monkeypatch.setenv("CODEX_HOME", str(tmp_path))
    (tmp_path / "models_cache.json").write_text(json.dumps({
        "identity": "private-account", "models": [
            {"slug": "coding-model", "display_name": "Coding model", "description": "Code and review", "visibility": "list", "context_window": 64000, "input_modalities": ["text", "image"], "model_messages": "private-instructions"},
            {"slug": "internal-model", "visibility": "hide"},
        ],
    }))
    models = asyncio.run(provider(CodexProvider).list_models())
    assert [m.name for m in models] == ["default", "coding-model"]
    assert models[1].details["display_name"] == "Coding model"
    assert models[1].context_length == 64000
    assert models[1].capabilities["vision"] is True
    serialized = json.dumps([m.to_dict() for m in models])
    assert "private-account" not in serialized
    assert "private-instructions" not in serialized
    assert "internal-model" not in serialized


@pytest.mark.parametrize("contents", [None, "broken json", '{"models": null}', '{"models": [null]}'])
def test_codex_missing_or_invalid_cache_keeps_default_and_custom_models(tmp_path, monkeypatch, contents):
    monkeypatch.setenv("CODEX_HOME", str(tmp_path))
    if contents is not None:
        (tmp_path / "models_cache.json").write_text(contents)
    models = asyncio.run(provider(CodexProvider, {"models": ["custom-model", "default", "custom-model"]}).list_models())
    assert [m.name for m in models] == ["default", "custom-model"]


def test_codex_oss_does_not_list_cloud_catalog(tmp_path, monkeypatch):
    monkeypatch.setenv("CODEX_HOME", str(tmp_path))
    (tmp_path / "models_cache.json").write_text('{"models": [{"slug": "cloud-model"}]}')
    models = asyncio.run(provider(CodexProvider, {"oss": True, "models": ["local-model"]}).list_models())
    assert [m.name for m in models] == ["default", "local-model"]


def test_claude_models_have_names_and_are_not_duplicated():
    claude = provider(ClaudeCodeProvider)
    models = asyncio.run(claude.list_models())
    assert [m.name for m in models][:2] == ["default", "claude-opus-5-6"]
    assert models[1].details["display_name"] == "Claude Opus 5.6"
    assert all(m.details["display_name"] != m.name for m in models)
    assert models[1].details["description"]
    models = asyncio.run(provider(ClaudeCodeProvider, {"models": ["default", "sonnet", "sonnet"]}).list_models())
    assert [m.name for m in models] == ["default", "sonnet"]


def test_hermes_runtime_applies_automatic_team_turn_budget(monkeypatch):
    async def check():
        seen = {}
        async def fake_run(*args, **kwargs):
            seen["max_turns"] = kwargs.get("max_turns")
            return {"text": "done", "usage": {}}
        monkeypatch.setattr(HermesProvider, "_run", fake_run)
        result = await provider(HermesProvider).run_agent(
            run_id="team-task", prompt="inspect", system="", cwd="/tmp", model="default",
            permissions={"write": False, "max_steps": 6}, on_event=None, timeout=30)
        assert result["text"] == "done"
        assert seen["max_turns"] == 6
    asyncio.run(check())


def test_cli_health_cancellation_reaps_process(monkeypatch):
    from atlas.providers import cli_agents

    async def check():
        started = asyncio.Event()
        class Process:
            returncode = None
            terminated = False
            calls = 0
            async def communicate(self):
                self.calls += 1
                if self.calls == 1:
                    started.set()
                    await asyncio.Event().wait()
                return b"", b""
            def terminate(self):
                self.terminated = True
                self.returncode = 0
            async def wait(self):
                return self.returncode
        process = Process()
        async def spawn(*args, **kwargs):
            return process
        monkeypatch.setattr(cli_agents, "find_binary", lambda *args: "/demo/claude")
        monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
        task = asyncio.create_task(provider(ClaudeCodeProvider).health())
        await started.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert process.terminated
        assert process.calls == 2
    asyncio.run(check())


def test_a_signed_out_claude_says_what_to_do(tmp_path):
    fake = tmp_path / "claude"
    fake.write_text("#!/bin/sh\ncat >/dev/null\necho '" + json.dumps({"type": "result", "is_error": True, "result": "Failed to authenticate: OAuth session expired and could not be refreshed"}) + "'\n")
    fake.chmod(0o755)
    claude = provider(ClaudeCodeProvider, {"binary": str(fake)})

    async def quiet(*_):
        pass
    with pytest.raises(ProviderError, match="claude auth login"):
        asyncio.run(claude.run_agent(run_id="r", prompt="hi", system="", cwd=str(tmp_path), model="claude-opus-5-6", permissions={}, on_event=quiet, timeout=20))


def test_codex_says_when_the_account_cannot_use_a_model(tmp_path):
    fake = tmp_path / "codex"
    (tmp_path / "said").write_text(json.dumps({"type": "turn.failed", "error": {"message": "The 'some-model' model is not supported when using Codex with a ChatGPT account."}}))
    fake.write_text(f"#!/bin/sh\ncat >/dev/null\ncat '{tmp_path}/said'\n")
    fake.chmod(0o755)

    async def quiet(*_):
        pass
    with pytest.raises(ProviderError, match="some-model in Codex. Pick another"):
        asyncio.run(provider(CodexProvider, {"binary": str(fake)}).run_agent(run_id="r", prompt="hi", system="", cwd=str(tmp_path), model="some-model", permissions={}, on_event=quiet, timeout=20))
