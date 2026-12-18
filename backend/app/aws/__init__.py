"""
Settings and boto3 clients for the AWS deployment.

Everything here is optional: with none of the variables set the backend runs
locally exactly as before (no auth, rule-based assistant, log-only notifier, local key).
"""
from .clients import aws_client, reset_clients
from .settings import AwsSettings, aws_settings

__all__ = ["AwsSettings", "aws_client", "aws_settings", "reset_clients"]
