#!/usr/bin/env python3
"""CDK entry point for the one-time CI stack (``make bootstrap-ci``).

Kept separate from app.py so the pipeline, which deploys app.py, can never
modify the role it deploys with.
"""

import os

import aws_cdk as cdk

from infra.ci_stack import GithubRepo, LifeboardCiStack

app = cdk.App()
config = app.node.try_get_context("lifeboard") or {}
github = config["github"]

LifeboardCiStack(
    app,
    "LifeboardCi",
    github_repo=GithubRepo(
        owner=github["owner"],
        owner_id=github["ownerId"],
        name=github["repo"],
        repo_id=github["repoId"],
    ),
    existing_oidc_provider_arn=os.environ.get("GITHUB_OIDC_PROVIDER_ARN") or None,
    env=cdk.Environment(
        account=os.environ.get("CDK_DEFAULT_ACCOUNT"),
        region=os.environ.get("CDK_DEFAULT_REGION"),
    ),
)

app.synth()
