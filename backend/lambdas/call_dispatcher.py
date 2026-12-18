"""
SQS -> one round of phone calls. The first round comes from the FIFO
critical-alerts queue; each following round is sent back to the standard
call-rounds queue with a delay, so no Lambda sleeps between rounds.
"""
import json
import logging
from typing import Any, Dict, Optional

from . import runtime
from app.aws.settings import aws_settings
from app.notify.dispatcher import CallDispatcher
from app.notify.queue import send_next_round

logger = logging.getLogger("lambdas.calls")


async def process(event: Dict[str, Any], dispatcher: Optional[CallDispatcher] = None, sqs=None) -> Dict[str, Any]:
    await runtime.ensure_database()
    dispatcher = dispatcher or CallDispatcher()
    failures = []
    for record in event.get("Records", []):
        try:
            message = json.loads(record["body"])
            alert_id, round_no = int(message["alert_id"]), int(message.get("round", 1))
        except (ValueError, KeyError, TypeError):
            logger.warning(f"Dropped malformed message {record.get('messageId')}")
            continue
        try:
            delay = await dispatcher.step(alert_id, round_no)
            if delay is not None:
                send_next_round(alert_id, round_no + 1, delay, dispatcher.config, sqs)
        except Exception as exc:
            logger.error(f"Alert {alert_id} round {round_no} failed: {type(exc).__name__}")
            failures.append({"itemIdentifier": record["messageId"]})
    return {"batchItemFailures": failures}


def handler(event, context):
    return runtime.run(lambda: process(event, CallDispatcher(config=aws_settings)))
