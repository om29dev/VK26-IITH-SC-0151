"""
Hand-off from the alert pipeline to the call dispatcher.

AWS: SQS. The first round goes to the FIFO critical-alerts queue (deduplicated
by alert id); later rounds go to a standard queue, because only standard queues
accept a per-message delay. Locally: an asyncio task in this process.
"""
import asyncio
import json
import logging
from typing import Any, Dict, Optional, Set

from app.aws.clients import aws_client
from app.aws.settings import AwsSettings, aws_settings

from .dispatcher import CallDispatcher

logger = logging.getLogger("notify.queue")

MAX_SQS_DELAY_SEC = 900
_local_tasks: Set[asyncio.Task] = set()


def _message(alert_id: int, round_no: int) -> str:
    return json.dumps({"alert_id": int(alert_id), "round": int(round_no)})


def send_first_round(alert_id: int, config: AwsSettings = aws_settings, sqs=None):
    url = config.critical_alert_queue_url
    request: Dict[str, Any] = {"QueueUrl": url, "MessageBody": _message(alert_id, 1)}
    if url.endswith(".fifo"):
        request["MessageGroupId"] = f"alert-{alert_id}"
        request["MessageDeduplicationId"] = f"alert-{alert_id}-1"
    (sqs or aws_client("sqs")).send_message(**request)


def send_next_round(alert_id: int, round_no: int, delay_sec: int, config: AwsSettings = aws_settings, sqs=None):
    url = config.call_rounds_queue_url or config.critical_alert_queue_url
    if url.endswith(".fifo"):
        raise RuntimeError("CALL_ROUNDS_QUEUE_URL must be a standard queue: FIFO queues cannot delay one message.")
    (sqs or aws_client("sqs")).send_message(
        QueueUrl=url, MessageBody=_message(alert_id, round_no), DelaySeconds=max(0, min(int(delay_sec), MAX_SQS_DELAY_SEC)))


async def enqueue_critical_alert(alert: Optional[Dict[str, Any]], config: AwsSettings = aws_settings):
    """Called once per NEW alert. Never raises: a broken call path must not stop telemetry."""
    if not alert or str(alert.get("severity", "")).lower() != "critical" or alert.get("id") is None:
        return
    alert_id = int(alert["id"])
    try:
        if config.critical_alert_queue_url:
            await asyncio.to_thread(send_first_round, alert_id, config)
            return
        task = asyncio.create_task(CallDispatcher(config=config).run_locally(alert_id))
        _local_tasks.add(task)
        task.add_done_callback(_finished)
    except Exception as exc:
        logger.error(f"Could not start calls for alert {alert_id}: {exc}")


def _finished(task: asyncio.Task):
    _local_tasks.discard(task)
    if not task.cancelled() and task.exception() is not None:
        logger.error(f"Call dispatch stopped: {task.exception()}")


async def cancel_local_dispatch():
    for task in list(_local_tasks):
        task.cancel()
    if _local_tasks:
        await asyncio.gather(*_local_tasks, return_exceptions=True)
    _local_tasks.clear()
