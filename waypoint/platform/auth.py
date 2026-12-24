"""Who is calling, and what they may do. A request carries a signed token that names a user and an
expiry; the user has one role; each action names the roles allowed to do it. Swap `sign` and `verify`
for your identity provider in production; the permission checks stay the same."""
import hashlib
import hmac
import time

MIN_SECRET = 32


class Forbidden(Exception):
    pass


class Unauthenticated(Exception):
    pass


def _mac(secret, body):
    return hmac.new(secret.encode(), body.encode(), hashlib.sha256).hexdigest()


def sign(secret, user_id, hours=8, now=None):
    if len(secret or "") < MIN_SECRET:
        raise ValueError(f"The signing secret needs at least {MIN_SECRET} characters.")
    body = f"v1.{user_id}.{int((now if now is not None else time.time()) + hours * 3600)}"
    return f"{body}.{_mac(secret, body)}"


def verify(secret, token, now=None):
    """The user id in a valid, unexpired token. The same error for every kind of bad token."""
    try:
        version, user_id, expires, mac = token.split(".")
        good = hmac.compare_digest(mac.encode(), _mac(secret, f"{version}.{user_id}.{expires}").encode())
        if good and version == "v1" and int(expires) > (now if now is not None else time.time()):
            return user_id
    except (ValueError, AttributeError):
        pass
    raise Unauthenticated("Sign in again.")


class Roles:
    def __init__(self, users, permissions):
        self.users, self.permissions = users, permissions  # users: {id: {name, role}}, permissions: {action: [roles]}

    def user(self, user_id):
        if user_id not in self.users:
            raise Forbidden("unknown user")
        return dict(self.users[user_id], id=user_id)

    def can(self, user_id, action):
        return user_id in self.users and self.users[user_id]["role"] in self.permissions.get(action, [])

    def require(self, user_id, action):
        u = self.user(user_id)
        if u["role"] not in self.permissions.get(action, []):
            allowed = ", ".join(self.permissions.get(action, [])) or "nobody"
            raise Forbidden(f"{u['name']} ({u['role']}) can't {action}; allowed: {allowed}")
        return u

    def matrix(self):
        roles = sorted({u["role"] for u in self.users.values()})
        return {"roles": roles, "actions": {a: [r in rs for r in roles] for a, rs in self.permissions.items()}}
