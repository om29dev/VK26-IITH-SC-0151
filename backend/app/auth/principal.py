from dataclasses import dataclass, field
from typing import Iterable, List, Optional

ADMIN = "admin"
OPERATOR = "operator"
VIEWER = "viewer"
ROLES = (VIEWER, OPERATOR, ADMIN)
_RANK = {role: rank for rank, role in enumerate(ROLES)}


def role_rank(role: Optional[str]) -> int:
    return _RANK.get(role or "", -1)


def role_from_groups(groups: Iterable[str]) -> Optional[str]:
    """The strongest of the user's Cognito groups that is a known role."""
    known = [g for g in groups if g in _RANK]
    return max(known, key=role_rank) if known else None


@dataclass(frozen=True)
class Principal:
    sub: str
    role: Optional[str]
    name: str = ""
    email: str = ""
    groups: List[str] = field(default_factory=list)

    def has(self, role: str) -> bool:
        return role_rank(self.role) >= role_rank(role)

    @property
    def label(self) -> str:
        return self.name or self.email or self.sub


# AUTH_MODE=off: one developer on their own machine holds every role
LOCAL_PRINCIPAL = Principal(sub="local-dev", role=ADMIN, name="Local operator", groups=[ADMIN])
