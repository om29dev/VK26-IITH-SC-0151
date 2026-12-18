from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_pole3_gateway_includes_aws_iot_and_dashboard():
    ino_path = ROOT / "firmware" / "pole3_gateway_hub" / "pole3_gateway_hub.ino"
    config_path = ROOT / "firmware" / "pole3_gateway_hub" / "aws_iot_config.h"
    dashboard_path = ROOT / "firmware" / "pole3_gateway_hub" / "dashboard.h"

    assert ino_path.is_file()
    assert config_path.is_file()
    assert dashboard_path.is_file()

    ino_text = ino_path.read_text(encoding="utf-8")
    assert '#include "aws_iot_config.h"' in ino_text
    assert '#include "dashboard.h"' in ino_text

    config_text = config_path.read_text(encoding="utf-8")
    for macro in (
        "AWS_IOT_ENDPOINT",
        "AWS_CERT_CA",
        "AWS_CERT_CRT",
        "AWS_CERT_PRIVATE",
    ):
        assert macro in config_text


def test_secrets_folder_gitignored_and_scripts_present():
    gitignore = (ROOT / ".gitignore").read_text(encoding="utf-8")
    assert "secrets/" in gitignore

    push_script = ROOT / "scripts" / "push-github-secrets.ps1"
    iot_script = ROOT / "scripts" / "setup-aws-iot.ps1"
    assert push_script.is_file()
    assert iot_script.is_file()
    assert "secrets" in push_script.read_text(encoding="utf-8")
    assert "secrets" in iot_script.read_text(encoding="utf-8")
