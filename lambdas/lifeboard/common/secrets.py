"""Widget secrets (API tokens and similar).

In AWS, secrets are SSM Parameter Store SecureStrings at
``/lifeboard/<widget>/<name>``. Standard parameters are free, unlike Secrets
Manager. Locally, the same secret is read from the environment variable
``LIFEBOARD_<WIDGET>_<NAME>``, which the dev tooling loads from ``.env.local``.
"""

from __future__ import annotations

import os
from functools import cache

from lifeboard.common.storage import is_local

SSM_PREFIX = "/lifeboard"


class MissingSecretError(LookupError):
    """Raised when a secret is not configured for the current environment."""


def local_env_var(widget: str, name: str) -> str:
    return f"LIFEBOARD_{widget}_{name}".upper().replace("-", "_")


def get_secret(widget: str, name: str) -> str:
    """Return the secret ``name`` belonging to ``widget``."""
    if is_local():
        var = local_env_var(widget, name)
        try:
            return os.environ[var]
        except KeyError:
            raise MissingSecretError(f"set {var} in .env.local") from None
    return _get_ssm_parameter(f"{SSM_PREFIX}/{widget}/{name}")


# Cached for the lifetime of a warm Lambda container to avoid an SSM call per run.
@cache
def _get_ssm_parameter(path: str) -> str:
    import boto3

    ssm = boto3.client("ssm")
    try:
        response = ssm.get_parameter(Name=path, WithDecryption=True)
    except ssm.exceptions.ParameterNotFound:
        raise MissingSecretError(f"SSM parameter {path} does not exist") from None
    return response["Parameter"]["Value"]
