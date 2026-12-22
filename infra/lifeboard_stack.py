"""CDK stack for the Lifeboard backend.

Topology::

    EventBridge ─▶ widget Lambdas ─▶ s3://<bucket>/widgets/<name>.json
    EventBridge ─▶ render Lambda  ─▶ s3://<bucket>/display/{device,public}/
                                                      │
                     CloudFront (OAC, display/ only) ◀┘
                       ├─ /device/*  X-Lifeboard-Key required ◀── ESP32
                       └─ /public/*  open, CORS               ◀── website simulator

Widgets and the renderer are decoupled through S3, not direct invocation. Each
widget runs at the cadence its data actually changes, and a failing widget
leaves its last payload in place instead of breaking the render. The renderer
is a Node function (``renderer/``); it also keeps private bookkeeping under
``render-state/`` so an unchanged input skips drawing.

Everything here is chosen to stay within the AWS always-free tier; see the
README cost section before adding resources.
"""

from __future__ import annotations

import json
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path

from aws_cdk import (
    CfnOutput,
    Duration,
    RemovalPolicy,
    Stack,
)
from aws_cdk import aws_budgets as budgets
from aws_cdk import aws_cloudfront as cloudfront
from aws_cdk import aws_cloudfront_origins as origins
from aws_cdk import aws_events as events
from aws_cdk import aws_events_targets as targets
from aws_cdk import aws_iam as iam
from aws_cdk import aws_lambda as lambda_
from aws_cdk import aws_logs as logs
from aws_cdk import aws_s3 as s3
from constructs import Construct

from infra.bundling import bundled_code, renderer_code

DEVICE_AUTH_FUNCTION = Path(__file__).resolve().parent / "cloudfront" / "device_auth.js"
RUNTIME = lambda_.Runtime.PYTHON_3_13
# The renderer reuses the dashboard's TypeScript template (Satori + resvg).
NODE_RUNTIME = lambda_.Runtime.NODEJS_22_X
ARCHITECTURE = lambda_.Architecture.ARM_64  # ~20% cheaper per GB-second than x86.
SSM_PREFIX = "/lifeboard"
# Renderer bookkeeping (render-input fingerprints); private, never served.
RENDER_STATE_PREFIX = "render-state/*"

# A widget payload older than this many of its own schedule intervals is shown
# as stale, which tolerates one or two missed or failed runs.
STALE_AFTER_INTERVALS = 3

# The device key is embedded in the CloudFront Function source, so restrict it
# to characters that cannot break out of a JavaScript string literal.
DEVICE_KEY_PATTERN = re.compile(r"^[A-Za-z0-9_-]{16,128}$")


@dataclass(frozen=True)
class FunctionSpec:
    """Deployment settings for one scheduled function.

    Attributes:
        name: Short identifier. For Python functions it selects
            ``lambdas/requirements/<name>.txt``; for widgets it is also the S3 key
            stem the function may write.
        handler: Lambda handler. For Python, a dotted path relative to the ``lambdas``
            code root; for Node, ``<file>.<export>`` inside the bundle.
        schedule: How often EventBridge invokes the function.
        memory_mb: Lambda memory; CPU scales with it.
        timeout: Hard limit per invocation.
        environment: Extra environment variables.
        runtime: Lambda runtime; Python unless stated.
        keeps_state: Widgets only. Also grants read and write on
            ``widget-state/<name>.json``, the widget's private bookkeeping (e.g. request
            caps that must hold across invocations).
    """

    name: str
    handler: str
    schedule: Duration
    memory_mb: int = 128
    timeout: Duration = field(default_factory=lambda: Duration.seconds(30))
    environment: Mapping[str, str] = field(default_factory=dict)
    runtime: lambda_.Runtime = RUNTIME
    keeps_state: bool = False

    @property
    def is_node(self) -> bool:
        return self.runtime.family == lambda_.RuntimeFamily.NODEJS


# Cadences are tuned to how often each source changes; together they need
# about 53k invocations a month, far under the 1M free requests. The local dev
# server (devtools) runs functions on these same schedules.
WIDGETS: tuple[FunctionSpec, ...] = (
    FunctionSpec("todos", "lifeboard.widgets.todos.handler.handler", Duration.minutes(5)),
    FunctionSpec("subway", "lifeboard.widgets.subway.handler.handler", Duration.minutes(2)),
    # Surf fetches all of its sources in parallel under a 40 s deadline
    # (FETCH_DEADLINE_S in its handler); the rest of the minute covers reading the
    # previous payload, reducing, and publishing.
    FunctionSpec(
        "surf",
        "lifeboard.widgets.surf.handler.handler",
        Duration.hours(1),
        timeout=Duration.seconds(60),
        # Surfline sits behind bot protection that may refuse Lambda's IP range; a
        # refusal costs only the Surfline section. Its SSM token is optional.
        environment={"SURFLINE_ENABLED": "true"},
        # Hourly request caps for NYC Surf Co and Surfline are kept in its state object;
        # one extra GET and PUT per run, about $0.004 a month.
        keeps_state=True,
    ),
)

# The renderer (renderer/src/lambda/handler.ts) skips drawing when its input is
# unchanged, so most runs only read state and rewrite two manifests. A real render
# (Satori layout + resvg rasterizing + ink snapping) is CPU-bound; memory buys CPU,
# which Lambda allocates in proportion, and below one full vCPU (1,769 MB) less
# memory means a proportionally longer run at about the same GB-seconds.
RENDER = FunctionSpec(
    "render",
    "index.handler",
    Duration.minutes(2),
    memory_mb=1024,
    timeout=Duration.seconds(60),
    runtime=NODE_RUNTIME,
)


def render_environment(widgets: Sequence[FunctionSpec] = WIDGETS) -> dict[str, str]:
    """Environment the renderer needs to know which widgets exist and when they go stale.

    Shared by the stack and the local dev server so both configure render identically.
    """
    return {
        "WIDGETS": ",".join(w.name for w in widgets),
        "STALE_AFTER_SECONDS": json.dumps(
            {w.name: w.schedule.to_seconds() * STALE_AFTER_INTERVALS for w in widgets},
            separators=(",", ":"),
        ),
    }


class LifeboardStack(Stack):
    def __init__(
        self,
        scope: Construct,
        construct_id: str,
        *,
        timezone: str,
        device_key: str,
        allowed_origins: Sequence[str],
        budget_email: str | None = None,
        **kwargs,
    ) -> None:
        super().__init__(scope, construct_id, **kwargs)
        if not DEVICE_KEY_PATTERN.fullmatch(device_key):
            raise ValueError("device_key must be 16-128 characters of [A-Za-z0-9_-]")

        # All contents are regenerated within minutes, so nothing is worth retaining.
        self.bucket = s3.Bucket(
            self,
            "Bucket",
            block_public_access=s3.BlockPublicAccess.BLOCK_ALL,
            encryption=s3.BucketEncryption.S3_MANAGED,
            enforce_ssl=True,
            removal_policy=RemovalPolicy.DESTROY,
            auto_delete_objects=True,
        )

        common_env = {"BUCKET_NAME": self.bucket.bucket_name, "TIMEZONE": timezone}

        for spec in WIDGETS:
            fn = self._scheduled_function(spec, common_env)
            self._grant_own_object_access(fn, spec)
            self._grant_ssm_read(fn, spec.name)

        render_fn = self._scheduled_function(RENDER, {**common_env, **render_environment()})
        self._grant_render_access(render_fn)

        # The website bakes this distribution's domain into its build. Changing
        # the construct ID replaces the distribution and breaks that URL.
        self.distribution = self._display_distribution(device_key, allowed_origins)
        if budget_email:
            self._cost_guardrail(budget_email)

        CfnOutput(self, "BucketName", value=self.bucket.bucket_name)
        CfnOutput(
            self,
            "DisplayBaseUrl",
            value=f"https://{self.distribution.distribution_domain_name}",
            description="Base URL for frames; see docs/display-contract.md for paths.",
        )

    def _scheduled_function(
        self, spec: FunctionSpec, environment: Mapping[str, str]
    ) -> lambda_.Function:
        construct_id = f"{spec.name.capitalize()}Function"

        # Explicit log group so retention is bounded; CloudWatch Logs storage is
        # the easiest way for a hobby stack to stop being free.
        log_group = logs.LogGroup(
            self,
            f"{construct_id}Logs",
            retention=logs.RetentionDays.ONE_WEEK,
            removal_policy=RemovalPolicy.DESTROY,
        )

        fn = lambda_.Function(
            self,
            construct_id,
            runtime=spec.runtime,
            architecture=ARCHITECTURE,
            handler=spec.handler,
            code=renderer_code() if spec.is_node else bundled_code(spec.runtime, spec.name),
            memory_size=spec.memory_mb,
            timeout=spec.timeout,
            environment={**environment, **spec.environment},
            log_group=log_group,
            # Scheduled jobs retry on the next tick; async retries would only
            # duplicate work and spend free-tier invocations.
            retry_attempts=0,
        )

        events.Rule(
            self,
            f"{construct_id}Schedule",
            schedule=events.Schedule.rate(spec.schedule),
            targets=[targets.LambdaFunction(fn)],
        )
        return fn

    def _grant_render_access(self, fn: lambda_.Function) -> None:
        """Read every widget payload; read and write frames and the renderer's own state.

        ``render-state/`` sits outside ``display/``, which is all the CDN can reach,
        so the renderer's bookkeeping is never served. No delete rights: the renderer
        only ever overwrites its fixed keys. ``grant_read`` includes ``ListBucket``,
        so a missing object reads as ``NoSuchKey`` rather than ``AccessDenied``.
        """
        self.bucket.grant_read(fn, "widgets/*")
        for prefix in ("display/*", RENDER_STATE_PREFIX):
            self.bucket.grant_read(fn, prefix)
            self.bucket.grant_put(fn, prefix)

    def _grant_own_object_access(self, fn: lambda_.Function, spec: FunctionSpec) -> None:
        """Allow a widget to write and read back its own payload (and its own state
        object, if it keeps one), and nothing else.

        Reading lets a widget carry a section forward from its last payload when every
        source for it fails. ``ListBucket`` is granted only for prefixes that are
        exactly the widget's own keys. S3 needs it to report a not-yet-written object as
        ``NoSuchKey`` rather than ``AccessDenied``, so the first run sees a clean "no
        previous payload"; the condition stops it from revealing any other key.
        """
        keys = [f"widgets/{spec.name}.json"]
        if spec.keeps_state:
            keys.append(f"widget-state/{spec.name}.json")
        for key in keys:
            self.bucket.grant_put(fn, key)
        fn.add_to_role_policy(
            iam.PolicyStatement(
                actions=["s3:GetObject"],
                resources=[self.bucket.arn_for_objects(key) for key in keys],
            )
        )
        fn.add_to_role_policy(
            iam.PolicyStatement(
                actions=["s3:ListBucket"],
                resources=[self.bucket.bucket_arn],
                conditions={"StringEquals": {"s3:prefix": keys[0] if len(keys) == 1 else keys}},
            )
        )

    def _grant_ssm_read(self, fn: lambda_.Function, widget: str) -> None:
        """Allow a widget to read its own SSM parameters.

        Parameters are created by hand as SecureStrings (CloudFormation cannot
        create them), and Standard parameters are free, unlike Secrets Manager.
        """
        fn.add_to_role_policy(
            iam.PolicyStatement(
                actions=["ssm:GetParameter", "ssm:GetParametersByPath"],
                resources=[
                    self.format_arn(
                        service="ssm",
                        resource="parameter",
                        resource_name=f"{SSM_PREFIX.lstrip('/')}/{widget}/*",
                    )
                ],
            )
        )

    def _display_distribution(
        self, device_key: str, allowed_origins: Sequence[str]
    ) -> cloudfront.Distribution:
        """Serve the ``display/`` prefix: open ``/public/*``, keyed everything else.

        CloudFront's always-free tier covers this traffic and keeps the bucket
        private. The default behavior requires the device key, so any path not
        explicitly made public fails closed.
        """
        origin = origins.S3BucketOrigin.with_origin_access_control(
            self.bucket, origin_path="/display"
        )

        # Clients request ``latest.png?v=<sha256>``. Keying the cache on ``v``
        # means a new frame always misses the cache instead of serving the old one.
        cache_policy = cloudfront.CachePolicy(
            self,
            "DisplayCachePolicy",
            default_ttl=Duration.seconds(30),
            min_ttl=Duration.seconds(0),
            max_ttl=Duration.minutes(5),
            query_string_behavior=cloudfront.CacheQueryStringBehavior.allow_list("v"),
            enable_accept_encoding_gzip=False,
            enable_accept_encoding_brotli=False,
        )

        device_auth = cloudfront.Function(
            self,
            "DeviceAuthFunction",
            runtime=cloudfront.FunctionRuntime.JS_2_0,
            code=cloudfront.FunctionCode.from_inline(
                DEVICE_AUTH_FUNCTION.read_text().replace("__DEVICE_KEY__", json.dumps(device_key))
            ),
            comment="Rejects requests without the display device key.",
        )

        public_cors = cloudfront.ResponseHeadersPolicy(
            self,
            "PublicCorsPolicy",
            cors_behavior=cloudfront.ResponseHeadersCorsBehavior(
                access_control_allow_origins=list(allowed_origins),
                access_control_allow_methods=["GET", "HEAD"],
                access_control_allow_headers=["*"],
                access_control_allow_credentials=False,
                access_control_expose_headers=["ETag"],
                access_control_max_age=Duration.minutes(10),
                origin_override=True,
            ),
        )

        common = {
            "origin": origin,
            "viewer_protocol_policy": cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
            "allowed_methods": cloudfront.AllowedMethods.ALLOW_GET_HEAD,
            "cache_policy": cache_policy,
        }
        return cloudfront.Distribution(
            self,
            "DisplayDistribution",
            default_behavior=cloudfront.BehaviorOptions(
                **common,
                function_associations=[
                    cloudfront.FunctionAssociation(
                        function=device_auth,
                        event_type=cloudfront.FunctionEventType.VIEWER_REQUEST,
                    )
                ],
            ),
            additional_behaviors={
                "/public/*": cloudfront.BehaviorOptions(
                    **common, response_headers_policy=public_cors
                ),
            },
            price_class=cloudfront.PriceClass.PRICE_CLASS_100,
        )

    def _cost_guardrail(self, email: str) -> None:
        """Email an alert if forecast monthly spend exceeds $1. The first two budgets are free."""
        budgets.CfnBudget(
            self,
            "MonthlyBudget",
            budget=budgets.CfnBudget.BudgetDataProperty(
                budget_type="COST",
                time_unit="MONTHLY",
                budget_limit=budgets.CfnBudget.SpendProperty(amount=1, unit="USD"),
            ),
            notifications_with_subscribers=[
                budgets.CfnBudget.NotificationWithSubscribersProperty(
                    notification=budgets.CfnBudget.NotificationProperty(
                        comparison_operator="GREATER_THAN",
                        notification_type="FORECASTED",
                        threshold=100,
                        threshold_type="PERCENTAGE",
                    ),
                    subscribers=[
                        budgets.CfnBudget.SubscriberProperty(
                            address=email, subscription_type="EMAIL"
                        )
                    ],
                )
            ],
        )
