#!/usr/bin/env python3
"""CDK entry point for the application stack.

Non-secret settings come from the ``lifeboard`` key in cdk.json context.
Secrets and personal details come from the environment, so they never land in git:

    LIFEBOARD_DEVICE_KEY    required; shared secret the display sends as X-Lifeboard-Key
    LIFEBOARD_BUDGET_EMAIL  optional; enables the $1/month budget alert
"""

import os
import sys

import aws_cdk as cdk

from infra.lifeboard_stack import LifeboardStack

app = cdk.App()
config = app.node.try_get_context("lifeboard") or {}

device_key = os.environ.get("LIFEBOARD_DEVICE_KEY")
if not device_key:
    sys.exit("LIFEBOARD_DEVICE_KEY is not set; see README 'Configuration'.")

LifeboardStack(
    app,
    "Lifeboard",
    timezone=config.get("timezone", "America/New_York"),
    allowed_origins=config.get("allowedOrigins", []),
    device_key=device_key,
    budget_email=os.environ.get("LIFEBOARD_BUDGET_EMAIL") or None,
    env=cdk.Environment(
        account=os.environ.get("CDK_DEFAULT_ACCOUNT"),
        region=os.environ.get("CDK_DEFAULT_REGION"),
    ),
)

app.synth()
