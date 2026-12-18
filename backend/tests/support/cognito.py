"""A user pool in memory, answering the calls the backend makes with Cognito's error names."""
import itertools

from botocore.exceptions import ClientError


def refuse(code: str, message: str = ""):
    raise ClientError({"Error": {"Code": code, "Message": message or code}}, "FakePool")


class FakeCognito:
    def __init__(self):
        self.users = {}
        self.emails = []  # (address, code)
        self.texts = []  # (number, code)
        self.sms_blocked = False
        self._codes = itertools.count(100001)

    def _mail(self, email: str, kind: str):
        code = str(next(self._codes))
        self.users[email][kind] = code
        self.emails.append((email, code))

    def sign_up(self, ClientId, Username, Password, UserAttributes):
        if Username in self.users:
            refuse("UsernameExistsException")
        if len(Password) < 8:
            refuse("InvalidPasswordException", "Password not long enough")
        attributes = {a["Name"]: a["Value"] for a in UserAttributes}
        attributes["sub"] = f"sub-{len(self.users) + 1}"
        self.users[Username] = {"password": Password, "confirmed": False, "attributes": attributes}
        self._mail(Username, "signup")

    def resend_confirmation_code(self, ClientId, Username):
        if Username not in self.users or self.users[Username]["confirmed"]:
            refuse("InvalidParameterException")
        self._mail(Username, "signup")

    def confirm_sign_up(self, ClientId, Username, ConfirmationCode):
        user = self.users.get(Username)
        if user is None:
            refuse("UserNotFoundException")
        if user["confirmed"]:
            refuse("NotAuthorizedException")
        if ConfirmationCode != user.get("signup"):
            refuse("CodeMismatchException")
        user["confirmed"] = True

    def initiate_auth(self, ClientId, AuthFlow, AuthParameters):
        email = AuthParameters["USERNAME"]
        user = self.users.get(email)
        if user is None or user["password"] != AuthParameters["PASSWORD"]:
            refuse("NotAuthorizedException")
        if not user["confirmed"]:
            refuse("UserNotConfirmedException")
        return {"AuthenticationResult": {"AccessToken": f"token:{email}"}}

    def _of(self, token: str) -> dict:
        return self.users[token.removeprefix("token:")]

    def get_user(self, AccessToken):
        return {"UserAttributes": [{"Name": k, "Value": v} for k, v in self._of(AccessToken)["attributes"].items()]}

    def get_user_attribute_verification_code(self, AccessToken, AttributeName):
        if self.sms_blocked:
            refuse("InvalidSmsRoleAccessPolicyException")
        code = str(next(self._codes))
        self._of(AccessToken)["phone_code"] = code
        self.texts.append((self._of(AccessToken)["attributes"]["phone_number"], code))

    def verify_user_attribute(self, AccessToken, AttributeName, Code):
        user = self._of(AccessToken)
        if Code != user.get("phone_code"):
            refuse("CodeMismatchException")
        user["attributes"]["phone_number_verified"] = "true"

    def forgot_password(self, ClientId, Username):
        if Username in self.users and self.users[Username]["confirmed"]:
            self._mail(Username, "reset")

    def confirm_forgot_password(self, ClientId, Username, ConfirmationCode, Password):
        user = self.users.get(Username)
        if user is None or ConfirmationCode != user.get("reset"):
            refuse("CodeMismatchException")
        user["password"] = Password
