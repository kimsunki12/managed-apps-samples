"""Build the Contoso native gate using node metadata exported by its actual designer."""

import argparse
import copy
import json
from pathlib import Path
from uuid import UUID, uuid5


FLOW_ID = UUID("b3ec2a14-08ea-7c70-971a-73384f9dd452")
SITE = "https://contoso.sharepoint.com/sites/Contoso_Demo"
RUN = "triggerOutputs()?['body/Title']"
BATCH = "triggerOutputs()?['body/BatchKey']"
RUN_ITEM = "_api/web/lists/getbytitle('CONTOSO_Runs')/items(@{triggerOutputs()?['body/ID']})"
TEXT = {"type": "string", "minLength": 1}
NUMBER = {"type": "number", "minimum": 0}
KEY = {"type": "string", "pattern": "^[a-f0-9]{64}$"}


def body(name):
    return f"body('{name}')"


def current(name):
    return f"items('{name}')"


def prop(expression, key):
    return f"{expression}?['{key}']"


def eq(expression):
    return {"enum": ["@" + expression]}


def wdl_json(value):
    """Construct typed JSON before handing it to schema or HTTP serializers."""
    def dynamic(child):
        if isinstance(child, str):
            return child.startswith("@")
        if isinstance(child, dict):
            return any(dynamic(item) for item in child.values())
        if isinstance(child, list):
            return any(dynamic(item) for item in child)
        return False

    def quote(text):
        return "'" + text.replace("'", "''") + "'"

    def fragment(child):
        if not dynamic(child):
            return quote(json.dumps(child, ensure_ascii=False, separators=(",", ":")))
        if isinstance(child, str):
            expression = child[2:-1] if child.startswith("@{") and child.endswith("}") else child[1:]
            serialized = f"string(createArray({expression}))"
            return f"substring({serialized}, 1, sub(length({serialized}), 2))"
        pairs = []
        if isinstance(child, dict):
            for key, item in child.items():
                pairs.append([quote(json.dumps(key) + ":"), fragment(item)])
            opening, closing = "{", "}"
        else:
            pairs = [[fragment(item)] for item in child]
            opening, closing = "[", "]"
        pieces = [quote(opening)]
        for index, pair in enumerate(pairs):
            if index:
                pieces.append(quote(","))
            pieces.extend(pair)
        pieces.append(quote(closing))
        return "concat(" + ", ".join(pieces) + ")"

    return "json(" + fragment(value) + ")" if dynamic(value) else None


def obj(properties, required=None):
    return {"type": "object", "properties": properties, "required": list(properties) if required is None else required}


def array(items, minimum=1, maximum=None, unique=False):
    schema = {"type": "array", "items": items, "minItems": minimum}
    if maximum is not None:
        schema["maxItems"] = maximum
    if unique:
        schema["uniqueItems"] = True
    return schema


def scoped_fields(employee=None, batch=True):
    fields = {"RunId": eq(RUN)}
    if batch:
        fields["BatchKey"] = eq(BATCH)
    if employee:
        fields["EmployeeId"] = eq(employee)
    return fields


def candidate_schema(person):
    names = (
        "id name dept rank email track examDate isVibeTrack mainExamRaw mainExamWeighted "
        "combinedScore certBonus rawTotalBeforeCap finalScore finalGrade effectiveGrade vibeRaw "
        "vibeConverted vibeStatus pointsToNextGrade nextGradeName totalQuestions correctQuestionsCount "
        "correctRate skills certificates yearlyTrend aiStatus aiSummaryComment strengthBullets weaknessBullets "
        "emailStatus recommendedCourse monitoUrl learningLoungeUrl"
    ).split()
    properties = {name: {"type": "string"} for name in names}
    for name in ("mainExamRaw", "mainExamWeighted", "combinedScore", "certBonus", "rawTotalBeforeCap", "finalScore", "correctRate"):
        properties[name] = copy.deepcopy(NUMBER)
    for name in ("vibeRaw", "vibeConverted", "pointsToNextGrade"):
        properties[name] = {"type": ["number", "null"], "minimum": 0}
    properties["nextGradeName"] = {"type": ["string", "null"]}
    properties["isVibeTrack"] = {"type": "boolean"}
    for name in ("totalQuestions", "correctQuestionsCount"):
        properties[name] = {"type": "integer", "minimum": 0}
    properties["totalQuestions"]["minimum"] = 1
    properties["skills"] = array(obj({
        "code": TEXT, "title": TEXT, "earned": NUMBER, "max": {"type": "number", "minimum": 0, "exclusiveMinimum": True},
        "correctCount": {"type": "integer", "minimum": 0}, "totalCount": {"type": "integer", "minimum": 1},
        "rate": {"type": "number", "minimum": 0, "maximum": 100}, "level": TEXT,
        "correctQuestions": array(TEXT, 0), "wrongQuestions": array(TEXT, 0), "aiComment": {"type": "string"},
    }))
    properties["certificates"] = array(obj({
        "name": TEXT, "recognized": {"type": "boolean"}, "bonusPoints": NUMBER, "note": {"type": "string"},
    }), 0)
    properties["yearlyTrend"] = array(obj({
        "year": {"type": "integer"}, "score": NUMBER, "grade": TEXT,
    }))
    for name in ("strengthBullets", "weaknessBullets"):
        properties[name] = array({"type": "string"}, 0)
    for field, column in (("id", "EmployeeId"), ("name", "Name"), ("email", "Email"), ("track", "Track"), ("dept", "Department"), ("rank", "Rank")):
        properties[field] = eq(prop(person, column))
    required = list(properties)
    properties["employeeNo"] = {"type": "string"}
    return obj(properties, required)


def machine_schema(criteria_version, source_manifest=None):
    count = "@length(" + source_manifest + ")" if source_manifest else 1
    return obj({
        "schemaVersion": {"enum": ["contoso-processing-v1"]}, "runId": eq(RUN), "batchKey": eq(BATCH),
        "completedStep": {"enum": [3]}, "criteriaVersion": eq(criteria_version),
        "manifest": array(obj({"name": TEXT, "sha256": KEY, "bytes": {"type": "integer", "minimum": 1}}),
                          count, count if source_manifest else None),
        "validation": obj({"employeeUnmatched": {"enum": [0]}, "questionUnmatched": {"enum": [0]},
                           "totalsMatch": {"enum": [True]}, "rowCountsMatch": {"enum": [True]}}),
        "candidates": array({"type": "object"}), "questions": array({"type": "object"}),
        "responses": array({"type": "object"}), "diagnosticEvidence": array({"type": "object"}),
    })


def persist_prepared_rows(b, parent, start_run, machine_uri):
    preparation = b.scope(parent, "Persist_Prepared_Data")
    errors = b.rows(preparation, "Reference_Preparation_Errors", "ValidationLogs", 0, " and Severity eq 'Error'")
    b.assert_true(preparation, "No_Reference_Preparation_Errors", f"equals(length({errors}), 0)")
    raw = b.http(preparation, "Read_Reference_Machine_Output", machine_uri)
    receipt = b.parse(preparation, "Reference_Machine_Output", raw,
                      machine_schema(prop(start_run, "CriteriaVersion")))
    draft_uri = machine_uri.replace("/normalized.json", "/diagnostics.json")
    draft_raw = b.http(preparation, "Read_Prepared_Drafts", draft_uri)
    draft_schema = json.loads(Path(__file__).with_name("native_diagnostics.schema.json").read_text(encoding="utf-8"))["items"]["properties"]["Draft"]
    drafts = b.parse(preparation, "Prepared_Drafts", draft_raw, array(draft_schema,
                     "@length(" + prop(receipt, "candidates") + ")", "@length(" + prop(receipt, "candidates") + ")"))
    candidate_ids = b.select(preparation, "Prepared_Candidate_IDs", prop(receipt, "candidates"), "@item()?['id']")
    b.parse(preparation, "Unique_Prepared_Candidate_IDs", candidate_ids, array(TEXT, unique=True))
    draft_ids = b.select(preparation, "Prepared_Draft_IDs", drafts, "@item()?['employeeId']")
    b.parse(preparation, "Unique_Prepared_Draft_IDs", draft_ids, array({"enum": "@" + candidate_ids}, unique=True))
    for table in ("Candidates", "QuestionBank", "SkillResults", "Results", "Responses", "Diagnostics"):
        existing = b.rows(preparation, "Existing_Reference_" + table, table, 0)
        b.assert_true(preparation, "Reference_" + table + "_Must_Be_Empty", f"equals(length({existing}), 0)")
    people = b.loop(preparation, "Create_Reference_People", prop(receipt, "candidates"))
    person = current("Create_Reference_People")
    b.parse(people, "Reference_Person_Contract", person, obj({
        "id": {"type": "string", "minLength": 1, "maxLength": 200},
        "name": {"type": "string"}, "email": TEXT, "track": TEXT,
        "dept": {"type": "string"}, "rank": {"type": "string"},
        "finalScore": NUMBER, "finalGrade": TEXT, "effectiveGrade": TEXT,
        "skills": array(obj({"code": {"type": "string", "minLength": 1, "maxLength": 1},
                             "title": TEXT, "rate": {"type": "number", "minimum": 0, "maximum": 100}})),
    }))
    fields = {"Title": f"@concat({RUN}, ':', {prop(person, 'id')})",
              "RunId": "@" + RUN, "BatchKey": "@" + BATCH, "EmployeeId": "@" + prop(person, "id")}
    for column, key in (("Name", "name"), ("Email", "email"), ("Track", "track"), ("Department", "dept"), ("Rank", "rank")):
        fields[column] = "@" + prop(person, key)
    b.http(people, "Create_Reference_Candidate", "_api/web/lists/getbytitle('CONTOSO_Candidates')/items", "POST", fields)
    b.http(people, "Create_Prepared_Result", "_api/web/lists/getbytitle('CONTOSO_Results')/items", "POST", {
        "Title": f"@concat({RUN}, ':', {prop(person, 'id')})",
        "RunId": "@" + RUN, "BatchKey": "@" + BATCH, "EmployeeId": "@" + prop(person, "id"),
        "Track": "@" + prop(person, "track"), "FinalScore": "@" + prop(person, "finalScore"),
        "Grade": "@" + prop(person, "finalGrade"), "EffectiveGrade": "@" + prop(person, "effectiveGrade"),
        "CandidateJSON": "@string(" + person + ")",
    })
    draft = b.query(people, "Prepared_Person_Draft", drafts, "item()?['employeeId']", prop(person, "id"))
    b.parse(people, "Single_Prepared_Person_Draft", draft, array(draft_schema, 1, 1))
    evidence = b.query(people, "Prepared_Person_Evidence", prop(receipt, "diagnosticEvidence"),
                       "item()?['employeeId']", prop(person, "id"))
    b.http(people, "Create_Prepared_Diagnosis", "_api/web/lists/getbytitle('CONTOSO_Diagnostics')/items", "POST", {
        "Title": f"@concat({RUN}, ':', {prop(person, 'id')})",
        "RunId": "@" + RUN, "BatchKey": "@" + BATCH, "EmployeeId": "@" + prop(person, "id"),
        "Status": "Draft", "DiagnosticJSON": "@string(first(" + draft + "))", "EvidenceJSON": "@string(" + evidence + ")",
    })
    codes = b.select(people, "Reference_Skill_Codes", prop(person, "skills"), "@item()?['code']")
    b.parse(people, "Unique_Reference_Skill_Codes", codes, array(TEXT, unique=True))
    skills = b.loop(people, "Create_Reference_Skills", prop(person, "skills"))
    skill = current("Create_Reference_Skills")
    b.http(skills, "Create_Reference_Skill", "_api/web/lists/getbytitle('CONTOSO_SkillResults')/items", "POST", {
        "Title": f"@concat({RUN}, ':', {prop(person, 'id')}, ':', {prop(skill, 'code')})",
        "RunId": "@" + RUN, "EmployeeId": "@" + prop(person, "id"),
        "Skill": "@" + prop(skill, "title"), "Rate": "@" + prop(skill, "rate"), "SkillJSON": "@string(" + skill + ")",
    })
    b.close(skills)
    b.close(people)
    questions = b.loop(preparation, "Create_Reference_Questions", prop(receipt, "questions"))
    question = current("Create_Reference_Questions")
    b.parse(questions, "Reference_Question_Contract", question, obj({
        "key": KEY, "track": TEXT, "title": TEXT, "skill": TEXT, "max": NUMBER,
        "explanation": {"type": "string"}, "answer": {"type": "string"}, "sourceFile": TEXT,
        "sourceTable": {"type": "integer", "minimum": 0},
    }))
    fields = {"Title": f"@concat({RUN}, ':', {prop(question, 'key')})", "RunId": "@" + RUN, "BatchKey": "@" + BATCH}
    for column, key in (("QuestionKey", "key"), ("Track", "track"), ("QuestionTitle", "title"), ("Skill", "skill"),
                        ("MaxPoints", "max"), ("Explanation", "explanation"), ("Answer", "answer"),
                        ("SourceFile", "sourceFile"), ("SourceTable", "sourceTable")):
        fields[column] = "@" + prop(question, key)
    b.http(questions, "Create_Reference_Question", "_api/web/lists/getbytitle('CONTOSO_QuestionBank')/items", "POST", fields)
    b.close(questions)
    responses = b.loop(preparation, "Create_Prepared_Responses", prop(receipt, "responses"))
    response = current("Create_Prepared_Responses")
    b.parse(responses, "Prepared_Response_Contract", response, obj({
        "employeeId": TEXT, "questionKey": KEY, "earned": NUMBER, "correct": {"type": "boolean"},
    }))
    b.http(responses, "Create_Prepared_Response", "_api/web/lists/getbytitle('CONTOSO_Responses')/items", "POST", {
        "Title": f"@concat({RUN}, ':', {prop(response, 'employeeId')}, ':', {prop(response, 'questionKey')})",
        "RunId": "@" + RUN, "EmployeeId": "@" + prop(response, "employeeId"),
        "QuestionKey": "@" + prop(response, "questionKey"), "Earned": "@" + prop(response, "earned"),
        "Correct": "@" + prop(response, "correct"),
    })
    b.close(responses)
    b.close(preparation)


class Builder:
    def __init__(self, baseline):
        if "clientdata" in baseline:
            baseline = json.loads(baseline["clientdata"])
        self.document = copy.deepcopy(baseline)
        definition = self.document["properties"]["definition"]
        self.trigger = next(iter(definition["triggers"].values()))
        associated = self.trigger["metadata"]["associatedData"]
        original = associated["graph"]["nodes"]
        self.templates = {}
        for node in original:
            kind = node["type"]
            if kind == "builtinFunction":
                kind = node["data"]["config"]["operationId"]
            self.templates.setdefault(kind, node)
        for kind in ("start", "ifElse", "agent", "scope", "connector", "parsejson", "query", "select", "loop", "end"):
            if kind not in self.templates:
                raise ValueError(f"Missing actual native node template: {kind}")
        def find_agent(actions):
            for action in actions.values():
                if action.get("metadata", {}).get("nodeId") == self.templates["agent"]["id"]:
                    return copy.deepcopy(action["inputs"]["host"])
                for children in (action.get("actions", {}), action.get("else", {}).get("actions", {})):
                    found = find_agent(children)
                    if found:
                        return found
            return None
        self.agent_host = find_agent(definition["actions"])
        if not self.agent_host or self.agent_host.get("operationId") not in ("InvokeAgent", "InvokeAgent_V2"):
            raise ValueError("The actual native Agent invocation template is missing or unsupported")
        self.nodes = [copy.deepcopy(self.templates["start"]), copy.deepcopy(self.templates["ifElse"])]
        self.edges = []
        self.mapping = {}
        self.names = set()
        self.associated = associated
        self.definition = definition
        self.root_if = self.nodes[1]
        self.root_if_name = associated["nodeActionMapping"][self.root_if["id"]][0]
        self.mapping[self.root_if["id"]] = [self.root_if_name]
        self.root_actions = {}
        self.sequence = {}
        self.branches = {}
        self.branch_sources = {}
        self.link(self.nodes[0], self.root_if)

    def node(self, kind, name, parent=None):
        if name in self.names:
            raise ValueError(f"Duplicate action name: {name}")
        self.names.add(name)
        node = copy.deepcopy(self.templates[kind])
        node["id"] = f"{node['type']}-{uuid5(FLOW_ID, name)}"
        node["name"] = name
        for key in ("selected", "measured", "parentId"):
            node.pop(key, None)
        node["data"].pop("settings", None)
        node["position"] = {"x": 60, "y": 80}
        if parent:
            node["parentId"] = parent["id"]
        self.nodes.append(node)
        action_name = node["id"] if kind == "end" else name
        self.mapping[node["id"]] = [action_name]
        return node, action_name

    def link(self, source, target, source_handle=None, target_handle=None):
        if source_handle is None and source["type"] in ("scope", "loop"):
            source_handle = "external-output"
        if target_handle is None and target["type"] in ("scope", "loop"):
            target_handle = "external-input"
        edge = {"id": f"edge-{source['id']}-{source_handle or 'default'}-{target['id']}-{target_handle or 'default'}",
                "source": source["id"], "target": target["id"]}
        if source_handle:
            edge["sourceHandle"] = source_handle
        if target_handle:
            edge["targetHandle"] = target_handle
        self.edges.append(edge)

    def attach(self, group, node, name, action, after=None):
        parent, actions = group
        previous = self.sequence.get(id(actions))
        if previous:
            self.link(previous[0], node)
            action["runAfter"] = {previous[1]: after or ["Succeeded"]}
            if after:
                node["data"]["settings"] = {"runAfter": {previous[0]["id"]: after}}
        elif id(actions) in self.branch_sources:
            source, handle = self.branch_sources[id(actions)]
            self.link(source, node, handle, "external-input" if node["type"] in ("scope", "loop") else None)
        elif parent:
            self.link(parent, node, "internal-source", "external-input" if node["type"] in ("scope", "loop") else None)
        actions[name] = action
        action["metadata"] = {"description": node["name"], "nodeId": node["id"]}
        self.sequence[id(actions)] = (node, name)
        return node, name

    def close(self, group):
        parent, actions = group
        if id(actions) in self.sequence:
            last = self.sequence[id(actions)][0]
            tails = [tail for tail in self.branches.get(last["id"], [last]) if tail["type"] != "end"]
            if id(actions) in self.branch_sources:
                source, _ = self.branch_sources[id(actions)]
                self.branches[source["id"]].extend(tails)
            elif parent:
                for tail in tails:
                    self.link(tail, parent, target_handle="internal-target")

    def scope(self, group, name, after=None):
        node, action_name = self.node("scope", name, group[0])
        action = {"type": "Scope", "actions": {}}
        self.attach(group, node, action_name, action, after)
        return node, action["actions"]

    def parse(self, group, name, expression, schema):
        def dynamic(value):
            if isinstance(value, str):
                return value.startswith("@")
            if isinstance(value, dict):
                return "pattern" in value or any(dynamic(child) for child in value.values())
            if isinstance(value, list):
                return any(dynamic(child) for child in value)
            return False

        def static(value):
            if isinstance(value, dict):
                return {key: static(child) for key, child in value.items()
                        if key != "pattern" and (key not in ("enum", "minItems", "maxItems") or not dynamic(child))}
            if isinstance(value, list):
                return [static(child) for child in value]
            return value

        def raw(value):
            return value[2:-1] if value.startswith("@{") and value.endswith("}") else value[1:]

        def conjunction(values):
            return values[0] if len(values) == 1 else "and(" + ", ".join(values) + ")"

        node, action_name = self.node("parsejson", name, group[0])
        parameters = {"content": "@string(" + expression + ")",
                      "schema": static(schema)}
        node["data"]["config"]["parameters"] = copy.deepcopy(parameters)
        self.attach(group, node, action_name, {"type": "ParseJson", "inputs": parameters})

        item_index = 0

        def checks(contract, value, check_group):
            nonlocal item_index
            result = []
            pattern = contract.get("pattern")
            if pattern == r"\S":
                result.append(f"not(empty(trim({value})))")
            elif pattern == "^[a-f0-9]{64}$":
                remaining = value
                for character in "0123456789abcdef":
                    remaining = f"replace({remaining}, '{character}', '')"
                result.append(f"and(equals(length({value}), 64), empty({remaining}))")
            elif pattern is not None:
                raise ValueError(f"Unsupported native pattern translation: {pattern}")
            allowed = contract.get("enum")
            if dynamic(allowed):
                if isinstance(allowed, list) and len(allowed) == 1:
                    result.append(f"equals({value}, {raw(allowed[0])})")
                else:
                    enum = raw(allowed) if isinstance(allowed, str) else wdl_json(allowed)
                    result.append(f"contains({enum}, {value})")
            minimum, maximum = contract.get("minItems"), contract.get("maxItems")
            if dynamic(minimum) and minimum == maximum:
                result.append(f"equals(length({value}), {raw(minimum)})")
            else:
                for bound, function in ((minimum, "greaterOrEquals"), (maximum, "lessOrEquals")):
                    if dynamic(bound):
                        result.append(f"{function}(length({value}), {raw(bound)})")
            for child in contract.get("allOf", []):
                result.extend(checks(child, value, check_group))
            for key, child in contract.get("properties", {}).items():
                result.extend(checks(child, prop(value, key), check_group))
            item_schema = contract.get("items", {})
            if dynamic(item_schema):
                if set(item_schema) <= {"type", "enum"} and isinstance(item_schema.get("enum"), str):
                    expected = raw(item_schema["enum"])
                    result.append(f"equals(length(union({value}, {expected})), length({expected}))")
                elif minimum == maximum == 1:
                    result.extend(checks(item_schema, f"first({value})", check_group))
                else:
                    item_index += 1
                    loop_name = name + "_Items_" + str(item_index)
                    item_group = self.loop(check_group, loop_name, value)
                    item_checks = checks(item_schema, current(loop_name), item_group)
                    if item_checks:
                        self.assert_true(item_group, loop_name + "_Check", conjunction(item_checks))
                    self.close(item_group)
            return result

        # The native designer silently replaces expression-valued schemas with {}.
        # Keep schemas static and enforce every dynamic constraint as a real action.
        constraints = checks(schema, body(name), group)
        if constraints:
            self.assert_true(group, name + "_Contract", conjunction(constraints))
        return body(name)

    def assert_true(self, group, name, expression):
        return self.parse(group, name, f"if({expression}, 'true', 'false')", {"enum": [True]})

    def select(self, group, name, expression, projection):
        node, action_name = self.node("select", name, group[0])
        parameters = {"from": "@" + expression, "select": projection}
        node["data"]["config"]["parameters"] = copy.deepcopy(parameters)
        self.attach(group, node, action_name, {"type": "Select", "inputs": parameters})
        return body(name)

    def query(self, group, name, expression, left, right):
        node, action_name = self.node("query", name, group[0])
        node["data"]["config"]["parameters"] = {
            "from": "@" + expression,
            "where": json.dumps({"and": [{"equals": ["@" + left, "@" + right]}]}),
        }
        self.attach(group, node, action_name, {
            "type": "Query", "inputs": {"from": "@" + expression, "where": f"@and(equals({left}, {right}))"},
        })
        return body(name)

    def http(self, group, name, uri, method="GET", payload=None, etag=None):
        node, action_name = self.node("connector", name, group[0])
        headers = {"Accept": "application/json;odata=minimalmetadata"}
        parameters = {"dataset": SITE, "parameters/method": method, "parameters/uri": uri, "parameters/headers": headers}
        if payload is not None:
            headers["Content-Type"] = "application/json;odata=nometadata"
            expression = wdl_json(payload)
            parameters["parameters/body"] = "@string(" + expression + ")" if expression else json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        if etag:
            headers.update({"X-HTTP-Method": "MERGE", "IF-MATCH": "@" + etag})
        node["data"]["config"]["parameters"] = copy.deepcopy(parameters)
        self.attach(group, node, action_name, {
            "type": "OpenApiConnection",
            "inputs": {"parameters": parameters, "host": {
                "apiId": "/providers/Microsoft.PowerApps/apis/shared_sharepointonline",
                "connectionName": node["data"]["config"]["connectionName"], "operationId": "HttpRequest",
            }},
        })
        return body(name)

    def rows(self, group, name, table, minimum=1, extra_filter=""):
        raw = self.http(group, "Read_" + name,
                        f"_api/web/lists/getbytitle('CONTOSO_{table}')/items?$filter=RunId eq '@{{{RUN}}}'{extra_filter}&$top=5000")
        self.assert_true(group, "No_" + name + "_Pagination",
                         f"and(empty({prop(raw, 'odata.nextLink')}), empty({prop(raw, '@odata.nextLink')}))")
        envelope = obj({"value": array({"type": "object"}, minimum)})
        self.parse(group, "Check_" + name + "_Page", raw, envelope)
        return prop(raw, "value")

    def loop(self, group, name, expression):
        node, action_name = self.node("loop", name, group[0])
        node["data"]["config"] = {"loopType": "foreach", "foreach": "@" + expression,
                                  "foreachRich": {"segments": [{"type": "static", "value": "@" + expression}]}}
        action = {"type": "Foreach", "foreach": f"@coalesce({expression}, json('[]'))", "actions": {}}
        self.attach(group, node, action_name, action)
        return node, action["actions"]

    def branch(self, group, name, left, right):
        node, action_name = self.node("ifElse", name, group[0])
        condition = str(uuid5(FLOW_ID, name + ":condition"))
        expression = {"and": [{"equals": ["@" + left, right]}]}
        node["data"]["config"] = {"conditions": [{"id": condition, "name": "If", "expression": json.dumps(expression, ensure_ascii=False)}]}
        node["data"]["outcomes"] = [{"id": "condition:" + condition, "label": "If"}, {"id": "else", "label": "Else"}]
        action = {"type": "If", "expression": expression, "actions": {}, "else": {"actions": {}}}
        self.attach(group, node, action_name, action)
        branches = []
        self.branches[node["id"]] = []
        for label, actions in (("condition:" + condition, action["actions"]), ("else", action["else"]["actions"])):
            self.branch_sources[id(actions)] = (node, label)
            branches.append((group[0], actions))
        return branches

    def finish(self, group, name, status, code="", message=""):
        node, action_name = self.node("end", name, group[0])
        node["data"]["config"] = {"runStatus": status, "errorCode": code, "errorMessage": message}
        inputs = {"runStatus": status}
        if status == "Failed":
            inputs["runError"] = {"code": code, "message": message}
        self.attach(group, node, action_name, {"type": "Terminate", "inputs": inputs})

    def audit(self, group, name, code, detail, severity="Info"):
        self.http(group, name, "_api/web/lists/getbytitle('CONTOSO_ValidationLogs')/items", "POST", {
            "Title": f"@{{concat({RUN}, ':{name}')}}", "RunId": "@{" + RUN + "}",
            "BatchKey": "@{" + BATCH + "}", "Stage": 4, "Severity": severity, "Code": code, "Detail": detail,
        })

    def render(self):
        self.definition["actions"] = {
            self.root_if_name: {"type": "If", "expression": json.loads(self.root_if["data"]["config"]["conditions"][0]["expression"]),
                                "actions": self.root_actions, "else": {"actions": {}},
                                "metadata": {"description": self.root_if["name"], "nodeId": self.root_if["id"]}},
        }
        for index, node in enumerate(self.nodes):
            node["position"] = {"x": 60, "y": 80 + index * 100}
            if node["type"] in ("scope", "loop"):
                node.update(width=900, height=300, style={"width": 900, "height": 300})
        # Lay out nested groups from the inside out without changing executable wiring.
        def layout(parent_id=None):
            children = [n for n in self.nodes if n.get("parentId") == parent_id]
            cursor = 80
            width = 500
            for node in children:
                if node["type"] in ("scope", "loop"):
                    child_width, child_height = layout(node["id"])
                    node.update(width=child_width, height=child_height, style={"width": child_width, "height": child_height})
                node["position"] = {"x": 60, "y": cursor}
                cursor += node.get("height", 66) + 70
                width = max(width, node.get("width", 240) + 120)
            return width, max(300, cursor)
        layout()
        self.associated["graph"]["nodes"] = self.nodes
        self.associated["graph"]["edges"] = self.edges
        self.associated["nodeActionMapping"] = self.mapping
        return self.document


def build(baseline):
    b = Builder(baseline)
    root = (None, b.root_actions)
    work = b.scope(root, "Process_Requested_Run")
    first_scope = work[0]
    b.link(b.root_if, first_scope, b.root_if["data"]["outcomes"][0]["id"], "external-input")
    start_run = b.http(work, "Read_Requested_Run", RUN_ITEM)
    run_fields = {"Title": eq(RUN), "BatchKey": eq(BATCH), "InputHash": eq("triggerOutputs()?['body/InputHash']"),
                  "SourceManifest": TEXT, "CriteriaVersion": TEXT,
                  "Id": eq("triggerOutputs()?['body/ID']"), "Status": TEXT, "Step": NUMBER, "odata.etag": TEXT}
    b.parse(work, "Validate_Run_Request", start_run, obj(run_fields))
    queued, handled = b.branch(work, "Only_Queued_Run", prop(start_run, "Status"), "Queued")
    b.finish(handled, "Already_Handled", "Succeeded")
    b.close(handled)
    b.http(queued, "Claim_Run", RUN_ITEM, "POST",
           {"Status": "Running", "Step": 1, "StartedAt": "@utcNow()", "RunError": None}, prop(start_run, "odata.etag"))
    agent, agent_name = b.node("agent", "Agent", queued[0])
    prompt = ('Workflow가 ETag로 선점한 Contoso 실행의 원본 처리·진단 초안 파일만 준비하세요. '
              'SKILL.md를 따라 전체 normalized.json과 검증된 diagnostics.json을 실행 폴더에 저장하세요. '
              '업무 목록 행은 생성하지 마세요. 여섯 목록의 직렬화·저장·독립 검증·공개는 Workflow만 수행합니다. '
              '요청 JSON: {"runId":"@{' + RUN + '}","workflowClaimed":true}')
    agent["data"]["config"]["instructions"] = prompt
    agent["data"]["config"]["instructionsRich"] = {"segments": [{"type": "static", "value": prompt}]}
    b.attach(queued, agent, agent_name, {"type": "OpenApiConnection", "inputs": {
        "parameters": {"body/prompt": prompt, "body/agentId": "contoso_CertificationOperations"},
        "host": copy.deepcopy(b.agent_host),
    }})
    machine_uri = "_api/web/GetFileByServerRelativeUrl('/sites/Contoso_Demo/CONTOSO/@{" + BATCH + "}/@{" + RUN + "}/normalized.json')/$value"
    persist_prepared_rows(b, queued, start_run, machine_uri)
    gate = b.scope(queued, "Validate_Persisted_Data")
    errors = b.rows(gate, "Processing_Errors", "ValidationLogs", 0, " and Severity eq 'Error'")
    b.assert_true(gate, "No_Processing_Errors", f"equals(length({errors}), 0)")
    source_manifest = b.parse(gate, "Uploaded_Source_Manifest", "json(" + prop(start_run, "SourceManifest") + ")",
                             array(obj({"fileName": TEXT, "sha256": KEY, "size": {"type": "integer", "minimum": 1}})))
    receipt_raw = b.http(gate, "Read_Machine_Output", machine_uri)
    receipt = b.parse(gate, "Machine_Output", receipt_raw, machine_schema(prop(start_run, "CriteriaVersion"), source_manifest))
    saved_drafts_raw = b.http(gate, "Read_Diagnostic_Artifact", machine_uri.replace("/normalized.json", "/diagnostics.json"))
    diagnostic = json.loads(Path(__file__).with_name("native_diagnostics.schema.json").read_text(encoding="utf-8"))["items"]["properties"]
    saved_drafts = b.parse(gate, "Diagnostic_Artifact", saved_drafts_raw, array(diagnostic["Draft"],
                          "@length(" + prop(receipt, "candidates") + ")", "@length(" + prop(receipt, "candidates") + ")"))
    manifest_files = b.select(gate, "Machine_Source_Names", prop(receipt, "manifest"), "@item()?['name']")
    b.parse(gate, "Unique_Machine_Source_Names", manifest_files, array(TEXT, unique=True))
    source_loop = b.loop(gate, "Each_Machine_Source", prop(receipt, "manifest"))
    source_item = current("Each_Machine_Source")
    original = b.query(source_loop, "Uploaded_Source", source_manifest, "item()?['fileName']", prop(source_item, "name"))
    b.parse(source_loop, "Exact_Uploaded_Source", original, array(obj({
        "fileName": eq(prop(source_item, "name")), "sha256": eq(prop(source_item, "sha256")),
        "size": eq(prop(source_item, "bytes")),
    }), 1, 1))
    b.close(source_loop)
    tables = {key: b.rows(gate, key, key) for key in
              ("Candidates", "QuestionBank", "Results", "Responses", "SkillResults", "Diagnostics")}
    expected_people = b.select(gate, "Calculated_Candidate_IDs", prop(receipt, "candidates"), "@item()?['id']")
    b.parse(gate, "Unique_Calculated_Candidate_IDs", expected_people, array(TEXT, unique=True))
    people = b.select(gate, "Candidate_IDs", tables["Candidates"], "@item()?['EmployeeId']")
    b.parse(gate, "Unique_Candidate_IDs", people,
            array({"enum": "@" + expected_people}, "@length(" + expected_people + ")", "@length(" + expected_people + ")", True))
    expected_questions = b.select(gate, "Calculated_Question_Keys", prop(receipt, "questions"), "@item()?['key']")
    b.parse(gate, "Unique_Calculated_Question_Keys", expected_questions, array(KEY, unique=True))
    questions = b.select(gate, "Question_Keys", tables["QuestionBank"], "@item()?['QuestionKey']")
    b.parse(gate, "Unique_Question_Keys", questions,
            array({"enum": "@" + expected_questions}, "@length(" + expected_questions + ")", "@length(" + expected_questions + ")", True))
    question_loop = b.loop(gate, "Each_Stored_Question", tables["QuestionBank"])
    stored_question = current("Each_Stored_Question")
    calculated_question = b.query(question_loop, "Calculated_Question", prop(receipt, "questions"),
                                  "item()?['key']", prop(stored_question, "QuestionKey"))
    b.parse(question_loop, "Single_Calculated_Question", calculated_question, array({"type": "object"}, 1, 1))
    question_fields = scoped_fields()
    for column, key in (("QuestionKey", "key"), ("Track", "track"), ("QuestionTitle", "title"), ("Skill", "skill"),
                        ("MaxPoints", "max"), ("Explanation", "explanation"), ("Answer", "answer"),
                        ("SourceFile", "sourceFile"), ("SourceTable", "sourceTable")):
        question_fields[column] = eq(prop("first(" + calculated_question + ")", key))
    b.parse(question_loop, "Exact_Stored_Question", stored_question, obj(question_fields))
    b.close(question_loop)
    for table in ("Results", "Diagnostics"):
        ids = b.select(gate, table + "_IDs", tables[table], "@item()?['EmployeeId']")
        b.parse(gate, "Check_" + table + "_IDs", ids,
                array({"type": "string", "enum": "@" + people}, "@length(" + people + ")", "@length(" + people + ")", True))
    for table, identity in (("Responses", "QuestionKey"), ("SkillResults", "Skill")):
        ids = b.select(gate, table + "_Employee_IDs", tables[table], "@item()?['EmployeeId']")
        b.parse(gate, "Check_" + table + "_Employees", ids, array({"type": "string", "enum": "@" + people}))
        keys = b.select(gate, table + "_Identities", tables[table], f"@concat(item()?['EmployeeId'], ':', item()?['{identity}'])")
        b.parse(gate, "Unique_" + table, keys, array(TEXT, unique=True))
    each = b.loop(gate, "Each_Candidate", tables["Candidates"])
    person = current("Each_Candidate")
    employee = prop(person, "EmployeeId")
    calculated_person = b.query(each, "Calculated_Person", prop(receipt, "candidates"), "item()?['id']", employee)
    b.parse(each, "Single_Calculated_Person", calculated_person, array({"type": "object"}, 1, 1))
    person_fields = scoped_fields(employee)
    for column, field in (("Name", "name"), ("Email", "email"), ("Track", "track"), ("Department", "dept"), ("Rank", "rank")):
        person_fields[column] = eq(prop("first(" + calculated_person + ")", field))
    b.parse(each, "Exact_Stored_Person", person, obj(person_fields))
    result = b.query(each, "Person_Result", tables["Results"], "item()?['EmployeeId']", employee)
    b.parse(each, "Single_Result", result, array(obj({**scoped_fields(employee), "CandidateJSON": TEXT}), 1, 1))
    candidate = b.parse(each, "Full_Candidate", "json(first(" + result + ")?['CandidateJSON'])",
                        {"allOf": [candidate_schema(person), eq("first(" + calculated_person + ")")]})
    for field, column in (("finalScore", "FinalScore"), ("finalGrade", "Grade"), ("effectiveGrade", "EffectiveGrade"), ("track", "Track")):
        b.assert_true(each, "Match_Result_" + column, f"equals({prop(candidate, field)}, first({result})?['{column}'])")
    skills = prop(candidate, "skills")
    titles = b.select(each, "Candidate_Skill_Titles", skills, "@item()?['title']")
    b.parse(each, "Unique_Candidate_Skills", titles, array(TEXT, unique=True))
    diagnoses = b.query(each, "Person_Diagnosis", tables["Diagnostics"], "item()?['EmployeeId']", employee)
    b.parse(each, "Single_Diagnosis", diagnoses, array(obj({**scoped_fields(employee), "Status": {"enum": ["Draft"]},
                                                         "DiagnosticJSON": TEXT, "EvidenceJSON": TEXT}), 1, 1))
    draft_schema = copy.deepcopy(diagnostic["Draft"])
    draft_schema["properties"]["employeeId"] = eq(employee)
    expected_draft = b.query(each, "Artifact_Person_Draft", saved_drafts, "item()?['employeeId']", employee)
    b.parse(each, "Single_Artifact_Person_Draft", expected_draft, array(diagnostic["Draft"], 1, 1))
    draft = b.parse(each, "Full_Diagnostic_Draft", f"json(first({diagnoses})?['DiagnosticJSON'])",
                    {"allOf": [draft_schema, eq("first(" + expected_draft + ")")]})
    evidence_schema = copy.deepcopy(diagnostic["Evidence"])
    evidence_schema["minItems"] = "@length(" + skills + ")"
    evidence_schema["maxItems"] = "@length(" + skills + ")"
    evidence_schema["items"]["properties"]["employeeId"] = eq(employee)
    evidence_schema["items"]["properties"]["track"] = eq(prop(person, "Track"))
    calculated_evidence = b.query(each, "Calculated_Evidence", prop(receipt, "diagnosticEvidence"),
                                  "item()?['employeeId']", employee)
    evidence_schema = {"allOf": [evidence_schema, eq(calculated_evidence)]}
    evidence = b.parse(each, "Full_Diagnostic_Evidence", f"json(first({diagnoses})?['EvidenceJSON'])", evidence_schema)
    evidence_titles = b.select(each, "Evidence_Skill_Titles", evidence, "@item()?['skill']")
    b.parse(each, "Complete_Evidence_Skills", evidence_titles,
            array({"enum": "@" + titles}, "@length(" + titles + ")", "@length(" + titles + ")", True))
    draft_titles = b.select(each, "Draft_Skill_Titles", prop(draft, "skills"), "@item()?['title']")
    b.parse(each, "Complete_Draft_Skills", draft_titles,
            array({"enum": "@" + titles}, "@length(" + titles + ")", "@length(" + titles + ")", True))
    responses = b.query(each, "Person_Responses", tables["Responses"], "item()?['EmployeeId']", employee)
    b.parse(each, "Complete_Responses", responses, array(obj({
        **scoped_fields(employee, False), "QuestionKey": {"enum": "@" + questions}, "Earned": NUMBER, "Correct": {"type": "boolean"},
    }), "@" + prop(candidate, "totalQuestions"), "@" + prop(candidate, "totalQuestions")))
    response_keys = b.select(each, "Person_Response_Keys", responses, "@item()?['QuestionKey']")
    skill_rows = b.query(each, "Person_Skill_Rows", tables["SkillResults"], "item()?['EmployeeId']", employee)
    b.parse(each, "Complete_Skill_Rows", skill_rows, array(obj({
        **scoped_fields(employee, False), "Skill": {"enum": "@" + titles}, "Rate": NUMBER, "SkillJSON": TEXT,
    }), "@length(" + skills + ")", "@length(" + skills + ")"))
    groups = b.loop(each, "Each_Evidence_Skill", evidence)
    skill = current("Each_Evidence_Skill")
    matching_skill = b.query(groups, "Calculated_Skill", skills, "item()?['title']", prop(skill, "skill"))
    b.parse(groups, "Single_Calculated_Skill", matching_skill, array({"type": "object"}, 1, 1))
    saved_skill = b.query(groups, "Stored_Skill", skill_rows, "item()?['Skill']", prop(skill, "skill"))
    b.parse(groups, "Single_Stored_Skill", saved_skill, array({"type": "object"}, 1, 1))
    b.parse(groups, "Exact_Stored_Skill_JSON", f"json(first({saved_skill})?['SkillJSON'])", eq("first(" + matching_skill + ")"))
    b.assert_true(groups, "Matching_Skill_Evidence",
                  f"and(equals({prop(skill, 'rate')}, first({matching_skill})?['rate']), "
                  f"equals(first({saved_skill})?['Rate'], {prop(skill, 'rate')}), "
                  f"equals(length({prop(skill, 'questions')}), first({matching_skill})?['totalCount']))")
    skill_keys = b.select(groups, "Skill_Question_Keys", prop(skill, "questions"), "@item()?['questionKey']")
    b.parse(groups, "Unique_Skill_Question_Keys", skill_keys, array({"enum": "@" + response_keys}, unique=True))
    draft_skill = b.query(groups, "Grounded_Draft_Skill", prop(draft, "skills"), "item()?['title']", prop(skill, "skill"))
    grounded = copy.deepcopy(diagnostic["Draft"]["properties"]["skills"]["items"])
    grounded["properties"]["evidenceQuestionKeys"]["items"] = {"enum": "@" + skill_keys}
    b.parse(groups, "Validate_Draft_References", draft_skill, array(grounded, 1, 1))
    b.close(groups)
    answers = b.loop(each, "Each_Response", responses)
    response = current("Each_Response")
    expected_response = b.query(answers, "Calculated_Response", prop(receipt, "responses"),
                                "concat(item()?['employeeId'], ':', item()?['questionKey'])",
                                f"concat({employee}, ':', {prop(response, 'QuestionKey')})")
    b.parse(answers, "Exact_Calculated_Response", expected_response, array(obj({
        "employeeId": eq(employee), "questionKey": eq(prop(response, "QuestionKey")),
        "earned": eq(prop(response, "Earned")), "correct": eq(prop(response, "Correct")),
    }), 1, 1))
    question = b.query(answers, "Source_Question", tables["QuestionBank"], "item()?['QuestionKey']", prop(response, "QuestionKey"))
    b.parse(answers, "Single_Source_Question", question, array(obj({
        **scoped_fields(), "QuestionKey": eq(prop(response, "QuestionKey")), "Track": eq(prop(person, "Track")),
        "QuestionTitle": TEXT, "Skill": TEXT, "MaxPoints": NUMBER, "Explanation": TEXT, "Answer": TEXT, "SourceFile": TEXT,
        "SourceTable": {"type": "integer", "minimum": 0},
    }), 1, 1))
    source = "first(" + question + ")"
    group = b.query(answers, "Response_Evidence_Group", evidence, "item()?['skill']", prop(source, "Skill"))
    b.parse(answers, "Single_Response_Evidence_Group", group, array({"type": "object"}, 1, 1))
    joined = b.query(answers, "Response_Evidence_Question", "first(" + group + ")?['questions']",
                     "item()?['questionKey']", prop(response, "QuestionKey"))
    evidence_fields = {"questionKey": eq(prop(response, "QuestionKey")), "correct": eq(prop(response, "Correct")),
                       "earned": eq(prop(response, "Earned"))}
    for key, column in (("title", "QuestionTitle"), ("max", "MaxPoints"), ("explanation", "Explanation"),
                        ("sourceFile", "SourceFile"), ("sourceTable", "SourceTable")):
        evidence_fields[key] = eq(prop(source, column))
    b.parse(answers, "Exact_Source_Evidence_Join", joined, array(obj(evidence_fields), 1, 1))
    b.assert_true(answers, "Valid_Answer_Score",
                  f"and(lessOrEquals({prop(response, 'Earned')}, {prop(source, 'MaxPoints')}), "
                  f"equals({prop(response, 'Correct')}, equals({prop(response, 'Earned')}, {prop(source, 'MaxPoints')})))")
    b.close(answers)
    b.close(each)
    b.close(gate)
    publish = b.scope(queued, "Publish_Verified_Run")
    live_run = b.http(publish, "Read_Run_For_Publication", RUN_ITEM)
    b.parse(publish, "Check_Publication_Run", live_run, obj({
        **run_fields, "Status": {"enum": ["Running"]},
    }))
    batch_uri = "_api/web/lists/getbytitle('CONTOSO_Batches')/items?$filter=Title eq '@{" + BATCH + "}'&$top=2"
    live_batch = b.http(publish, "Read_Batch_For_Publication", batch_uri)
    batch_schema = obj({"value": array(obj({"Id": {"type": "integer"}, "Title": eq(BATCH),
                                          "PendingRunId": eq(RUN), "Status": {"enum": ["Processing"]}, "odata.etag": TEXT}), 1, 1)})
    b.parse(publish, "Check_Publication_Lease", live_batch, batch_schema)
    b.http(publish, "Promote_Verified_Run", RUN_ITEM, "POST", {
        "Status": "AwaitingReview", "Step": 4, "FinishedAt": "@utcNow()", "ResultCount": "@length(" + people + ")", "RunError": None,
    }, prop(live_run, "odata.etag"))
    b.http(publish, "Promote_Verified_Batch",
           "_api/web/lists/getbytitle('CONTOSO_Batches')/items(@{first(" + live_batch + "?['value'])?['Id']})", "POST",
           {"ActiveRunId": "@{" + RUN + "}", "PendingRunId": None, "Status": "Review"},
           "first(" + live_batch + "?['value'])?['odata.etag']")
    published_run = b.http(publish, "Read_Published_Run", RUN_ITEM)
    b.parse(publish, "Verify_Published_Run", published_run, obj({
        "Title": eq(RUN), "BatchKey": eq(BATCH), "Status": {"enum": ["AwaitingReview", "Completed"]},
        "Step": {"enum": [4]}, "ResultCount": eq("length(" + people + ")"),
    }))
    published_batch = b.http(publish, "Read_Published_Batch", batch_uri)
    b.parse(publish, "Verify_Published_Batch", published_batch, obj({"value": array(obj({
        "Title": eq(BATCH), "ActiveRunId": eq(RUN), "PendingRunId": {"enum": [None]},
        "Status": {"enum": ["Review", "Confirmed"]},
    }), 1, 1)}))
    b.audit(publish, "Audit_Verified_Publication", "NATIVE_PERSISTED_CONTRACT_VERIFIED",
            "독립 Workflow가 전체 저장 계약·진단 근거·응답/문항 조인과 공개 전환을 실제 재조회하여 확인했습니다.")
    b.close(publish)
    b.close(queued)
    b.close(work)
    failure = b.scope(root, "Handle_Processing_Failure", ["Failed", "TimedOut", "Skipped"])
    failed_run = b.http(failure, "Read_Failure_Run", RUN_ITEM)
    b.parse(failure, "Check_Failure_Run_Identity", failed_run, obj({
        "Title": eq(RUN), "BatchKey": eq(BATCH), "Status": TEXT, "odata.etag": TEXT,
    }))
    failed_batch = b.http(failure, "Read_Failure_Batch", batch_uri)
    b.parse(failure, "Check_Failure_Batch", failed_batch, obj({"value": array({"type": "object"}, 1, 1)}))
    active, inactive = b.branch(failure, "Is_Already_Active", "first(" + failed_batch + "?['value'])?['ActiveRunId']", "@{" + RUN + "}")
    verified, unverified = b.branch(active, "Gate_Actually_Succeeded", "actions('Validate_Persisted_Data')?['status']", "Succeeded")
    b.audit(verified, "Audit_Reconciled_Publication", "NATIVE_PUBLICATION_RECONCILED",
            "공개 응답 오류 후 독립 검증 성공과 실제 ActiveRunId를 재조회했습니다. 공개 실행을 실패로 덮어쓰지 않습니다.")
    b.finish(verified, "Publication_Reconciled", "Succeeded")
    b.close(verified)
    b.audit(unverified, "Audit_Unverified_Active", "UNVERIFIED_ACTIVE_POINTER",
            "독립 검증 성공 없이 현재 실행이 공개 포인터에 있습니다. 자동 성공 처리하지 않으며 운영자 확인이 필요합니다.", "Error")
    b.finish(unverified, "Unverified_Active_Failed", "Failed", "UNVERIFIED_ACTIVE_POINTER", "독립 검증 없는 공개 상태입니다.")
    b.close(unverified)
    b.close(active)
    known, unknown = b.branch(inactive, "Can_Finalize_Failure",
                             "and(equals(actions('Claim_Run')?['status'], 'Succeeded'), "
                             "or(equals(actions('Agent')?['status'], 'Succeeded'), equals(actions('Agent')?['status'], 'Skipped')), "
                             f"or(equals({prop(failed_run, 'Status')}, 'Running'), "
                             f"and(equals({prop(failed_run, 'Status')}, 'AwaitingReview'), "
                             "equals(actions('Validate_Persisted_Data')?['status'], 'Succeeded'), "
                             f"equals(first({failed_batch}?['value'])?['PendingRunId'], {RUN}))))", True)
    error_rows = b.rows(known, "Failure_Errors", "ValidationLogs", 0, " and Severity eq 'Error'")
    detail = f"@if(greater(length({error_rows}), 0), concat('[', first({error_rows})?['Code'], '] ', first({error_rows})?['Detail']), '[PERSISTED_PAYLOAD_VALIDATION_FAILED] 독립 저장 계약 검증 또는 공개 전환에 실패했습니다.')"
    b.http(known, "Mark_Run_Failed", RUN_ITEM, "POST", {"Status": "Failed", "FinishedAt": "@utcNow()", "RunError": detail},
           prop(failed_run, "odata.etag"))
    b.audit(known, "Audit_Native_Failure", "NATIVE_PROCESSING_FAILED", detail, "Error")
    owns_batch, superseded = b.branch(known, "Still_Pending_Failed_Run",
                                     "first(" + failed_batch + "?['value'])?['PendingRunId']", "@{" + RUN + "}")
    b.parse(owns_batch, "Check_Failed_Batch_Lease", "first(" + failed_batch + "?['value'])", obj({
        "Title": eq(BATCH), "PendingRunId": eq(RUN), "odata.etag": TEXT, "Id": {"type": "integer"},
    }))
    b.http(owns_batch, "Restore_Failed_Batch_Status",
           "_api/web/lists/getbytitle('CONTOSO_Batches')/items(@{first(" + failed_batch + "?['value'])?['Id']})", "POST",
           {"Status": "@if(empty(first(" + failed_batch + "?['value'])?['ActiveRunId']), 'Failed', 'Review')"},
           "first(" + failed_batch + "?['value'])?['odata.etag']")
    b.finish(owns_batch, "Processing_Failed", "Failed", "NATIVE_PROCESSING_FAILED", detail)
    b.close(owns_batch)
    b.finish(superseded, "Superseded_Processing_Failed", "Failed", "NATIVE_PROCESSING_FAILED", detail)
    b.close(superseded)
    b.close(known)
    unknown_detail = "[NATIVE_AGENT_COMPLETION_UNCONFIRMED] 하위 Agent 종료를 확인할 수 없거나 실행이 이미 종료 상태입니다. 실행 상태와 기존 공개 결과를 덮어쓰지 않았으며 운영자 확인이 필요합니다."
    b.audit(unknown, "Audit_Unconfirmed_Agent", "NATIVE_AGENT_COMPLETION_UNCONFIRMED", unknown_detail, "Error")
    b.finish(unknown, "Agent_Unconfirmed", "Failed", "NATIVE_AGENT_COMPLETION_UNCONFIRMED", unknown_detail)
    b.close(unknown)
    b.close(inactive)
    b.close(failure)
    return b.render()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    result = build(json.loads(args.baseline.read_text(encoding="utf-8")))
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"output": str(args.output), "workflowId": str(FLOW_ID)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
