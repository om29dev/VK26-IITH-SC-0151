"""
Phone calls for a critical alert: CALLING -> (ACKNOWLEDGED | ESCALATED | NO_RECIPIENTS).

Each round calls every recipient once, in parallel. The next round is scheduled
by the caller (asyncio locally, an SQS delay in AWS) so a Lambda never sleeps.
Rounds are claimed in the database, so a redelivered message never calls twice.
"""
import asyncio
import logging
from typing import Any, Dict, List, Optional

from app.aws.envelope import get_cipher
from app.aws.settings import AwsSettings, aws_settings

from . import repo
from .notifier import Notifier, get_notifier

logger = logging.getLogger("notify.dispatcher")

ACKNOWLEDGED = "ACKNOWLEDGED"
ESCALATED = "ESCALATED"
NO_RECIPIENTS = "NO_RECIPIENTS"
GONE = "ALERT_GONE"

def hazard_phrase(alert_type: str) -> str:
    """voltage_surge, landslide_tilt, tilt_collapse (fusion_engine) as words a listener understands."""
    key = (alert_type or "").upper()
    if "VOLT" in key or "ELECTRO" in key:
        return "voltage hazard"
    if "TILT" in key:
        return "tilt hazard"
    return "critical hazard"


def render(template: str, alert: Dict[str, Any]) -> str:
    """Only the node number and the kind of hazard: nothing about the place or the people."""
    node = alert.get("node_number") or alert.get("pole_id")
    try:
        return template.format(node=node, hazard=hazard_phrase(alert.get("alert_type", "")))
    except (KeyError, IndexError, ValueError):
        return f"NIRIKSHA critical alert. Node {node}, {hazard_phrase(alert.get('alert_type', ''))}."


class CallDispatcher:
    def __init__(self, notifier: Optional[Notifier] = None, config: AwsSettings = aws_settings):
        self._notifier = notifier
        self.config = config

    @property
    def notifier(self) -> Notifier:
        return self._notifier or get_notifier()

    async def _call_all(self, alert: Dict[str, Any], targets: List[Dict[str, Any]], round_no: int, text: str):
        cipher = get_cipher()

        async def one(target):
            try:
                phone = cipher.decrypt(target["phone_cipher"])
                message_id = await self.notifier.call(phone, text, {"alert_id": str(alert["id"]), "round": str(round_no)})
                await repo.record_attempt(alert["id"], target["kind"], target["id"], round_no, message_id, "QUEUED")
            except Exception as exc:
                logger.warning(f"Call for alert {alert['id']} round {round_no} failed: {type(exc).__name__}")
                await repo.record_attempt(alert["id"], target["kind"], target["id"], round_no, None, "FAILED",
                                          type(exc).__name__)

        await asyncio.gather(*(one(t) for t in targets))

    async def step(self, alert_id: int, round_no: int = 1) -> Optional[int]:
        """Runs one round. Returns the delay before the next round, or None when calling is over."""
        if not await repo.claim_round(alert_id, round_no):
            logger.info(f"Alert {alert_id} round {round_no} already handled.")
            # The round ran but scheduling the next one may have failed: schedule it again, never call again
            state = await repo.dispatch_state(alert_id)
            if state and state["state"] == "CALLING" and state["rounds_done"] == round_no:
                return self.config.call_round_interval_sec
            return None
        alert = await repo.alert_for_call(alert_id)
        if alert is None:
            await repo.finish_dispatch(alert_id, GONE)
            return None
        if alert["status"] != "UNRESOLVED":
            await repo.finish_dispatch(alert_id, ACKNOWLEDGED)
            return None

        if round_no > self.config.call_max_rounds:
            admins = await repo.escalation_recipients()
            await self._call_all(alert, admins, round_no, render(self.config.call_escalation_template, alert))
            await repo.finish_dispatch(alert_id, ESCALATED)
            logger.warning(f"Alert {alert_id} not acknowledged after {self.config.call_max_rounds} rounds; escalated.")
            return None

        targets = await repo.recipients(alert.get("network"))
        if not targets:
            await repo.finish_dispatch(alert_id, NO_RECIPIENTS)
            logger.error(f"Critical alert {alert_id}: nobody on the call list can be called.")
            return None
        await self._call_all(alert, targets, round_no, render(self.config.call_message_template, alert))
        return self.config.call_round_interval_sec

    async def run_locally(self, alert_id: int):
        """Every round in this process, for the local backend without SQS."""
        round_no = 1
        while True:
            delay = await self.step(alert_id, round_no)
            if delay is None:
                return
            await asyncio.sleep(delay)
            round_no += 1
