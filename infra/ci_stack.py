"""One-time stack that lets GitHub Actions deploy the app without long-lived keys.

GitHub's OIDC token is exchanged for a short-lived role that can do one thing:
assume the CDK bootstrap roles. Those roles perform the actual deployment, so
this role never holds broad permissions itself.

Deployed by hand with admin credentials (``make bootstrap-ci``), never by the
pipeline, so the pipeline cannot widen its own trust policy.
"""

from __future__ import annotations

from dataclasses import dataclass

from aws_cdk import CfnOutput, Duration, Stack
from aws_cdk import aws_iam as iam
from constructs import Construct

GITHUB_OIDC_URL = "https://token.actions.githubusercontent.com"
GITHUB_OIDC_HOST = GITHUB_OIDC_URL.removeprefix("https://")
# Qualifier of the default CDK bootstrap; change if bootstrapped with --qualifier.
CDK_BOOTSTRAP_QUALIFIER = "hnb659fds"


@dataclass(frozen=True)
class GithubRepo:
    """A GitHub repository, identified by both name and immutable numeric IDs.

    GitHub's OIDC tokens use the immutable subject format
    ``repo:<owner>@<owner_id>/<name>@<repo_id>:...``. Pinning the numeric IDs
    means a deleted-and-recreated repository with the same name cannot assume
    the role. Look the IDs up with
    ``gh api repos/<owner>/<name>/actions/oidc/customization/sub``.
    """

    owner: str
    owner_id: int
    name: str
    repo_id: int

    @property
    def full_name(self) -> str:
        return f"{self.owner}/{self.name}"

    def oidc_subject(self, environment: str) -> str:
        """The ``sub`` claim of a job running in GitHub environment ``environment``."""
        return (
            f"repo:{self.owner}@{self.owner_id}/{self.name}@{self.repo_id}"
            f":environment:{environment}"
        )


class LifeboardCiStack(Stack):
    def __init__(
        self,
        scope: Construct,
        construct_id: str,
        *,
        github_repo: GithubRepo,
        deploy_environment: str = "production",
        existing_oidc_provider_arn: str | None = None,
        **kwargs,
    ) -> None:
        """
        Args:
            github_repo: The repository allowed to deploy.
            deploy_environment: GitHub environment the deploy job must run in.
                Scoping trust to an environment (rather than a branch) lets
                GitHub's environment protection rules gate deploys.
            existing_oidc_provider_arn: An account has at most one GitHub OIDC
                provider; pass its ARN if another project already created it.
        """
        super().__init__(scope, construct_id, **kwargs)

        provider_arn = existing_oidc_provider_arn or (
            iam.OidcProviderNative(
                self,
                "GithubOidcProvider",
                url=GITHUB_OIDC_URL,
                client_ids=["sts.amazonaws.com"],
            ).oidc_provider_arn
        )

        role = iam.Role(
            self,
            "DeployRole",
            role_name="lifeboard-github-deploy",
            description=f"Assumed by GitHub Actions in {github_repo.full_name} to run cdk deploy.",
            max_session_duration=Duration.hours(1),
            assumed_by=iam.WebIdentityPrincipal(
                provider_arn,
                conditions={
                    "StringEquals": {
                        f"{GITHUB_OIDC_HOST}:aud": "sts.amazonaws.com",
                        f"{GITHUB_OIDC_HOST}:sub": github_repo.oidc_subject(deploy_environment),
                    }
                },
            ),
        )
        role.add_to_policy(
            iam.PolicyStatement(
                actions=["sts:AssumeRole"],
                resources=[
                    f"arn:{self.partition}:iam::{self.account}:role/cdk-{CDK_BOOTSTRAP_QUALIFIER}-*"
                ],
            )
        )

        CfnOutput(
            self,
            "DeployRoleArn",
            value=role.role_arn,
            description="Set as the AWS_DEPLOY_ROLE_ARN repository variable in GitHub.",
        )
