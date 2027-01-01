"""Schemas for structured output and tool arguments.

A JSON Schema as a dict, or a model class with ``model_json_schema`` and
``model_validate`` (Pydantic), checked without depending on it.
"""

from __future__ import annotations

import json
import re
from typing import Any

MOST_ISSUES = 20
MOST_DEPTH = 64

def json_schema_of(schema: Any) -> dict[str, Any]:
    if isinstance(schema, dict):
        return schema
    described: dict[str, Any] = schema.model_json_schema()
    return described

def check(schema: Any, value: Any) -> tuple[Any, list[str]]:
    """The validated value and no issues, or None and what is wrong."""
    if not isinstance(schema, dict):
        try:
            return schema.model_validate(value), []
        except ValueError as error:
            return None, [str(error)]
    issues: list[str] = []
    _walk(schema, schema, value, "$", issues, 0)
    return (value, []) if not issues else (None, issues)

def parse_json(text: str) -> tuple[Any, list[str]]:
    """The JSON a model wrote, with or without a code fence around it."""
    trimmed = text.strip()
    fenced = re.fullmatch(r"```[a-zA-Z]*\s*(.*?)\s*```", trimmed, re.DOTALL)
    try:
        return json.loads(fenced[1] if fenced else trimmed), []
    except ValueError:
        return None, ["$: the answer is not valid JSON"]

def _fits(kind: str, value: Any) -> bool:
    if kind == "null":
        return value is None
    if kind == "boolean":
        return isinstance(value, bool)
    if kind == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if kind == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if kind == "string":
        return isinstance(value, str)
    if kind == "array":
        return isinstance(value, list)
    return kind == "object" and isinstance(value, dict)

def _same(left: Any, right: Any) -> bool:
    return type(left) is type(right) and bool(left == right)

def _walk(
    root: dict[str, Any], rule: Any, value: Any, path: str, issues: list[str], depth: int
) -> None:
    """The common keywords of JSON Schema; one it does not know is not enforced."""
    if len(issues) >= MOST_ISSUES:
        return
    if rule is False:
        issues.append(f"{path}: not allowed")
        return
    if not isinstance(rule, dict):
        return
    if depth > MOST_DEPTH:
        issues.append(f"{path}: nested too deeply")
        return

    def add(message: str) -> None:
        issues.append(f"{path}: {message}")

    def child(next_rule: Any, item: Any, at: str) -> None:
        _walk(root, next_rule, item, at, issues, depth + 1)

    def passes(next_rule: Any) -> bool:
        own: list[str] = []
        _walk(root, next_rule, value, path, own, depth + 1)
        return not own

    ref = rule.get("$ref")
    if isinstance(ref, str) and ref.startswith("#/"):
        target: Any = root
        for key in ref[2:].split("/"):
            target = target.get(key) if isinstance(target, dict) else None
        child(target, value, path)
    if rule.get("nullable") is True and value is None:
        return
    if "type" in rule:
        kinds = rule["type"] if isinstance(rule["type"], list) else [rule["type"]]
        if not any(_fits(kind, value) for kind in kinds):
            add(f"expected {' or '.join(kinds)}")
            return
    if "const" in rule and not _same(rule["const"], value):
        add(f"expected {json.dumps(rule['const'])}")
    if "enum" in rule and not any(_same(option, value) for option in rule["enum"]):
        add(f"expected one of {json.dumps(rule['enum'])}")
    for part in rule.get("allOf", []):
        child(part, value, path)
    if "anyOf" in rule and not any(passes(part) for part in rule["anyOf"]):
        add("matches none of anyOf")
    if "oneOf" in rule and sum(passes(part) for part in rule["oneOf"]) != 1:
        add("must match exactly one of oneOf")

    if isinstance(value, str):
        if len(value) < rule.get("minLength", 0):
            add(f"shorter than {rule['minLength']}")
        if "maxLength" in rule and len(value) > rule["maxLength"]:
            add(f"longer than {rule['maxLength']}")
        if "pattern" in rule and not re.search(rule["pattern"], value):
            add("does not match pattern")
    elif isinstance(value, (int, float)) and not isinstance(value, bool):
        if "minimum" in rule and value < rule["minimum"]:
            add(f"less than {rule['minimum']}")
        if "maximum" in rule and value > rule["maximum"]:
            add(f"more than {rule['maximum']}")
    elif isinstance(value, list):
        if len(value) < rule.get("minItems", 0):
            add(f"fewer than {rule['minItems']} items")
        if "maxItems" in rule and len(value) > rule["maxItems"]:
            add(f"more than {rule['maxItems']} items")
        if "items" in rule:
            for index, item in enumerate(value):
                child(rule["items"], item, f"{path}[{index}]")
    elif isinstance(value, dict):
        properties = rule.get("properties", {})
        for name in rule.get("required", []):
            if name not in value:
                issues.append(f"{path}.{name}: required")
        for name, item in value.items():
            if name in properties:
                child(properties[name], item, f"{path}.{name}")
            elif "additionalProperties" in rule:
                child(rule["additionalProperties"], item, f"{path}.{name}")
