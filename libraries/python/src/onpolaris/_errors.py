"""Every failure the client raises. None of them carries the API key."""

from __future__ import annotations

class PolarError(Exception):
    def __init__(
        self,
        message: str,
        *,
        status: int | None = None,
        type: str | None = None,
        code: str | None = None,
        retry_after: float | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.status = status
        self.type = type
        self.code = code
        #: Seconds to wait before asking again, when the server said.
        self.retry_after = retry_after

class AuthenticationError(PolarError):
    """The key is missing, invalid, revoked or expired."""

class PermissionDeniedError(PolarError):
    """The key or its owner may not do this."""

class NotFoundError(PolarError):
    """No such model, route or record for this key."""

class InvalidRequestError(PolarError):
    """The request was refused as written."""

class LimitError(PolarError):
    """A rate, budget or credit limit was reached; see ``retry_after``."""

class UnavailableError(PolarError):
    """Polaris or the model provider could not answer."""

class PolarTimeoutError(PolarError):
    """No answer within the timeout."""

class SchemaError(PolarError):
    """The model's answer did not fit the schema."""

    def __init__(self, message: str, text: str, issues: list[str]) -> None:
        super().__init__(message, type="schema_error")
        self.text = text
        self.issues = issues

#: Named here because the function below has a parameter called ``type``.
_ErrorClass = type[PolarError]


def error_for(
    message: str,
    *,
    status: int = 0,
    type: str | None = None,
    code: str | None = None,
    retry_after: float | None = None,
) -> PolarError:
    """The error for a refusal, by the type the server named and else its status."""
    chosen: _ErrorClass
    if type == "authentication_error" or status == 401:
        chosen = AuthenticationError
    elif type == "permission_error" or status == 403:
        chosen = PermissionDeniedError
    elif type == "not_found_error" or status == 404:
        chosen = NotFoundError
    elif type in ("rate_limit_error", "billing_error") or status in (402, 429):
        chosen = LimitError
    elif type == "timeout_error" or status in (408, 504):
        chosen = PolarTimeoutError
    elif type in ("overloaded_error", "api_error") or status >= 500:
        chosen = UnavailableError
    else:
        chosen = InvalidRequestError
    return chosen(message, status=status or None, type=type, code=code, retry_after=retry_after)
