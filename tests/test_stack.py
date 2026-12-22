import json

import aws_cdk as cdk
import pytest
from aws_cdk.assertions import Match, Template

from infra.bundling import (
    RENDERER_ENTRY,
    RENDERER_ROOT,
    RESVG_PACKAGE,
    esbuild_args,
    locked_version,
    resvg_install_args,
)
from infra.ci_stack import GithubRepo, LifeboardCiStack
from infra.lifeboard_stack import RENDER, WIDGETS, LifeboardStack, render_environment

DEVICE_KEY = "test-device-key-0123456789"
ORIGINS = ["https://www.soohyunchoi.com", "http://localhost:3000"]


def _app() -> cdk.App:
    # Skip asset bundling so tests do not need Docker.
    return cdk.App(context={"aws:cdk:bundling-stacks": []})


def _synth(**overrides) -> Template:
    kwargs = {
        "timezone": "America/New_York",
        "device_key": DEVICE_KEY,
        "allowed_origins": ORIGINS,
        **overrides,
    }
    return Template.from_stack(LifeboardStack(_app(), "Test", **kwargs))


@pytest.fixture(scope="module")
def template() -> Template:
    return _synth()


def _distribution_config(template: Template) -> dict:
    (distribution,) = template.find_resources("AWS::CloudFront::Distribution").values()
    return distribution["Properties"]["DistributionConfig"]


def test_one_function_and_schedule_per_widget_plus_render(template):
    expected = len(WIDGETS) + 1
    functions = template.find_resources(
        "AWS::Lambda::Function", {"Properties": {"Architectures": ["arm64"]}}
    )
    assert len(functions) == expected
    template.resource_count_is("AWS::Events::Rule", expected)


def _render_function(template: Template) -> dict:
    (render,) = [
        resource
        for logical_id, resource in template.find_resources("AWS::Lambda::Function").items()
        if logical_id.startswith("RenderFunction")
    ]
    return render["Properties"]


def test_render_is_a_node_arm64_function(template):
    render = _render_function(template)

    assert render["Runtime"] == "nodejs22.x"
    assert render["Architectures"] == ["arm64"]
    assert render["Handler"] == RENDER.handler == "index.handler"
    assert render["MemorySize"] == RENDER.memory_mb
    assert render["Timeout"] == RENDER.timeout.to_seconds()


def test_render_runs_every_two_minutes(template):
    (rule,) = [
        resource
        for logical_id, resource in template.find_resources("AWS::Events::Rule").items()
        if logical_id.startswith("RenderFunctionSchedule")
    ]
    assert rule["Properties"]["ScheduleExpression"] == "rate(2 minutes)"


def test_render_logs_to_its_own_bounded_log_group(template):
    render = _render_function(template)
    (log_group_id,) = [
        logical_id
        for logical_id in template.find_resources("AWS::Logs::LogGroup")
        if logical_id.startswith("RenderFunctionLogs")
    ]

    assert render["LoggingConfig"]["LogGroup"] == {"Ref": log_group_id}


def test_render_gets_shared_render_environment(template):
    template.has_resource_properties(
        "AWS::Lambda::Function",
        {
            "Handler": RENDER.handler,
            "Environment": {
                "Variables": Match.object_like(
                    {**render_environment(), "TIMEZONE": "America/New_York"}
                )
            },
        },
    )
    variables = _render_function(template)["Environment"]["Variables"]
    assert "Ref" in json.dumps(variables["BUCKET_NAME"])


def test_render_object_access_is_scoped(template):
    statements = _s3_statements(template, "render")
    by_key: dict[str, set[str]] = {}
    for statement in statements:
        resources = statement["Resource"]
        for resource in resources if isinstance(resources, list) else [resources]:
            if "Fn::Join" in resource:
                by_key.setdefault(_s3_object_key(resource), set()).update(_actions(statement))

    assert set(by_key) == {"/widgets/*", "/display/*", "/render-state/*"}
    assert "s3:PutObject" not in by_key["/widgets/*"]
    for key in ("/display/*", "/render-state/*"):
        assert {"s3:GetObject*", "s3:PutObject"} <= by_key[key]
    all_actions = {action for actions in by_key.values() for action in actions}
    assert not any(action.startswith("s3:Delete") for action in all_actions)


def test_stale_threshold_scales_with_schedule():
    stale = json.loads(render_environment()["STALE_AFTER_SECONDS"])

    assert stale["subway"] < stale["todos"] < stale["surf"]


def _widget_policy_statements(template: Template, function: str) -> list[dict]:
    prefix = f"{function.capitalize()}FunctionServiceRoleDefaultPolicy"
    (policy,) = [
        resource
        for logical_id, resource in template.find_resources("AWS::IAM::Policy").items()
        if logical_id.startswith(prefix)
    ]
    return policy["Properties"]["PolicyDocument"]["Statement"]


def _s3_object_key(resource: dict) -> str:
    """The key part of an ``arn_for_objects`` resource, e.g. ``/widgets/surf.json``."""
    (_bucket_arn, key) = resource["Fn::Join"][1]
    return key


def _actions(statement: dict) -> list[str]:
    action = statement["Action"]
    return [action] if isinstance(action, str) else action


def _s3_statements(template: Template, function: str) -> list[dict]:
    return [
        statement
        for statement in _widget_policy_statements(template, function)
        if any(action.startswith("s3:") for action in _actions(statement))
    ]


def _own_keys(spec) -> list[str]:
    """The object keys a widget may read and write: its payload, plus its state if kept."""
    keys = [f"widgets/{spec.name}.json"]
    if spec.keeps_state:
        keys.append(f"widget-state/{spec.name}.json")
    return keys


def _resources(statement: dict) -> list:
    resources = statement["Resource"]
    return resources if isinstance(resources, list) else [resources]


@pytest.mark.parametrize("spec", WIDGETS, ids=lambda spec: spec.name)
def test_widget_reads_and_writes_only_its_own_objects(template, spec):
    object_statements = [
        statement
        for statement in _s3_statements(template, spec.name)
        if "s3:ListBucket" not in _actions(statement)
    ]

    for key in _own_keys(spec):
        actions = {
            action
            for statement in object_statements
            if f"/{key}" in [_s3_object_key(r) for r in _resources(statement)]
            for action in _actions(statement)
        }
        assert {"s3:PutObject", "s3:GetObject"} <= actions, key
    granted = {_s3_object_key(r) for s in object_statements for r in _resources(s)}
    assert granted == {f"/{key}" for key in _own_keys(spec)}
    actions = {action for statement in object_statements for action in _actions(statement)}
    assert not any(action.startswith(("s3:List", "s3:Delete")) for action in actions)


def test_only_surf_keeps_state():
    assert [spec.name for spec in WIDGETS if spec.keeps_state] == ["surf"]


@pytest.mark.parametrize("spec", WIDGETS, ids=lambda spec: spec.name)
def test_widget_may_list_only_its_own_keys(template, spec):
    """ListBucket makes S3 report a missing object as NoSuchKey, not AccessDenied."""
    (statement,) = [
        statement
        for statement in _s3_statements(template, spec.name)
        if "s3:ListBucket" in _actions(statement)
    ]

    assert _actions(statement) == ["s3:ListBucket"]
    assert statement["Effect"] == "Allow"
    keys = _own_keys(spec)
    expected = keys[0] if len(keys) == 1 else keys
    assert statement["Condition"] == {"StringEquals": {"s3:prefix": expected}}
    (bucket_id,) = template.find_resources("AWS::S3::Bucket")
    assert statement["Resource"] == {"Fn::GetAtt": [bucket_id, "Arn"]}


def test_widget_reads_only_its_own_ssm_parameters(template):
    (statement,) = [
        statement
        for statement in _widget_policy_statements(template, "surf")
        if any(action.startswith("ssm:") for action in _actions(statement))
    ]

    assert set(_actions(statement)) == {"ssm:GetParameter", "ssm:GetParametersByPath"}
    assert ":parameter/lifeboard/surf/*" in json.dumps(statement["Resource"])


def test_surfline_is_enabled_in_aws(template):
    (surf,) = [spec for spec in WIDGETS if spec.name == "surf"]
    template.has_resource_properties(
        "AWS::Lambda::Function",
        {
            "Handler": surf.handler,
            "Environment": {"Variables": Match.object_like({"SURFLINE_ENABLED": "true"})},
        },
    )


def test_surf_timeout_leaves_room_after_its_fetch_deadline(template):
    from lifeboard.widgets.surf.handler import FETCH_DEADLINE_S, PUBLISH_RESERVE_S

    (surf,) = [spec for spec in WIDGETS if spec.name == "surf"]
    assert surf.timeout.to_seconds() >= FETCH_DEADLINE_S + PUBLISH_RESERVE_S
    assert surf.memory_mb == 128
    template.has_resource_properties(
        "AWS::Lambda::Function",
        {"Handler": surf.handler, "Timeout": surf.timeout.to_seconds(), "MemorySize": 128},
    )


def test_bucket_is_private(template):
    template.has_resource_properties(
        "AWS::S3::Bucket",
        {
            "PublicAccessBlockConfiguration": {
                "BlockPublicAcls": True,
                "BlockPublicPolicy": True,
                "IgnorePublicAcls": True,
                "RestrictPublicBuckets": True,
            }
        },
    )


def test_log_retention_is_bounded(template):
    for log_group in template.find_resources("AWS::Logs::LogGroup").values():
        assert log_group["Properties"]["RetentionInDays"] == 7


def test_default_behavior_requires_device_key(template):
    default = _distribution_config(template)["DefaultCacheBehavior"]

    assert default["FunctionAssociations"][0]["EventType"] == "viewer-request"
    assert "ResponseHeadersPolicyId" not in default
    (function,) = template.find_resources("AWS::CloudFront::Function").values()
    assert json.dumps(DEVICE_KEY) in function["Properties"]["FunctionCode"]


def test_public_behavior_is_open_with_cors(template):
    (public,) = _distribution_config(template)["CacheBehaviors"]

    assert public["PathPattern"] == "/public/*"
    assert "FunctionAssociations" not in public
    assert "ResponseHeadersPolicyId" in public
    template.has_resource_properties(
        "AWS::CloudFront::ResponseHeadersPolicy",
        {
            "ResponseHeadersPolicyConfig": {
                "CorsConfig": Match.object_like({"AccessControlAllowOrigins": {"Items": ORIGINS}})
            }
        },
    )


def test_cache_key_includes_only_version_query_string(template):
    template.has_resource_properties(
        "AWS::CloudFront::CachePolicy",
        {
            "CachePolicyConfig": Match.object_like(
                {
                    "ParametersInCacheKeyAndForwardedToOrigin": Match.object_like(
                        {
                            "QueryStringsConfig": {
                                "QueryStringBehavior": "whitelist",
                                "QueryStrings": ["v"],
                            }
                        }
                    )
                }
            )
        },
    )


def test_outputs_base_url(template):
    template.has_output("DisplayBaseUrl", {})


@pytest.mark.parametrize("bad_key", ["short", "has spaces in it!!", 'quote"injection-attempt'])
def test_rejects_unsafe_device_keys(bad_key):
    with pytest.raises(ValueError, match="device_key"):
        _synth(device_key=bad_key)


def test_budget_is_optional(template):
    template.resource_count_is("AWS::Budgets::Budget", 0)
    _synth(budget_email="alerts@example.com").resource_count_is("AWS::Budgets::Budget", 1)


OIDC = "token.actions.githubusercontent.com"


def test_ci_role_is_scoped_to_repo_environment_and_cdk_roles():
    stack = LifeboardCiStack(
        _app(),
        "Ci",
        github_repo=GithubRepo(owner="owner", owner_id=1, name="repo", repo_id=2),
        env=cdk.Environment(account="123456789012", region="us-east-1"),
    )
    template = Template.from_stack(stack)

    template.has_resource_properties(
        "AWS::IAM::Role",
        {
            "AssumeRolePolicyDocument": Match.object_like(
                {
                    "Statement": [
                        Match.object_like(
                            {
                                "Condition": {
                                    "StringEquals": {
                                        f"{OIDC}:aud": "sts.amazonaws.com",
                                        f"{OIDC}:sub": "repo:owner@1/repo@2:environment:production",
                                    }
                                }
                            }
                        )
                    ]
                }
            )
        },
    )
    (policy,) = template.find_resources("AWS::IAM::Policy").values()
    (statement,) = policy["Properties"]["PolicyDocument"]["Statement"]
    assert statement["Action"] == "sts:AssumeRole"
    assert "cdk-hnb659fds-*" in json.dumps(statement["Resource"])


def test_renderer_bundle_is_esm_with_native_rasterizer_external(tmp_path):
    args = esbuild_args(tmp_path)

    assert args[0] == RENDERER_ENTRY
    assert f"--outfile={tmp_path / 'index.mjs'}" in args
    assert "--format=esm" in args
    assert "--external:@resvg/resvg-js" in args
    assert RENDER.handler.split(".")[0] == "index"


def test_renderer_installs_the_locked_linux_arm64_rasterizer(tmp_path):
    version = locked_version(RENDERER_ROOT / "package-lock.json", RESVG_PACKAGE)
    args = resvg_install_args(tmp_path, version)

    assert f"{RESVG_PACKAGE}@{version}" in args
    assert {"--os=linux", "--cpu=arm64", "--libc=glibc", "--ignore-scripts"} <= set(args)
