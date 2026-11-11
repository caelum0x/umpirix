"""Lead scoring with OpenJev typed decisions (Python, standard library only).

Each inbound lead (company + message) gets three typed judgments in one request: buying
stage (score), company segment (choice) and whether it is a real inquiry or a vendor
pitch (choice). The points formula is ordinary code, so sales can re-weight it without
re-running inference, and uncertain leads are flagged for a human look.

    npm run dev          # in the repo root (or: docker compose up -> port 3000)
    OPENJEV_BASE_URL=http://localhost:8080 python3 examples/lead-scoring/score.py
"""

import json
import os
import urllib.request
from pathlib import Path

BASE_URL = os.environ.get("OPENJEV_BASE_URL", "http://localhost:8080").rstrip("/")
MODEL = os.environ.get("OPENJEV_MODEL", "system-one")
KEY = os.environ.get("OPENJEV_API_KEY")

STAGES = ["just curious", "researching", "evaluating vendors", "ready to buy"]
QUESTIONS = {
    "stage": {"type": "score", "instructions": "How close is this lead to buying?", "criteria": STAGES},
    "segment": {
        "type": "choice",
        "instructions": "What kind of organisation is this lead from?",
        "criteria": {
            "enterprise": "large company, hundreds or thousands of employees, procurement",
            "smb": "small or mid-sized business, startup, SaaS team",
            "individual": "hobbyist, indie developer, student, personal email",
        },
    },
    "kind": {
        "type": "choice",
        "instructions": "What is this inbound message?",
        "criteria": {
            "inquiry": "a potential customer asking about our product, pricing, demo, evaluation or use",
            "vendor_pitch": "someone advertising their own services to us: SEO, outsourcing, developers for hire, marketing",
        },
    },
}

# Scoring policy: plain code, easy to re-weight.
SEGMENT_POINTS = {"enterprise": 30, "smb": 20, "individual": 0}
PITCH_MIN_CONFIDENCE = 0.7  # only a confident "vendor_pitch" marks a lead as junk
REVIEW_BELOW = 0.7  # uncertain segment or kind -> a person takes a look


def grade(points: int) -> str:
    if points >= 70:
        return "hot"
    if points >= 45:
        return "warm"
    return "cold"


def judge(lead: dict) -> dict:
    state = f"Company: {lead['company']}\nMessage: {lead['message']}"
    headers = {"content-type": "application/json"}
    if KEY:
        headers["authorization"] = f"Bearer {KEY}"
    body = json.dumps({"model": MODEL, "state": state, "questions": QUESTIONS}).encode()
    req = urllib.request.Request(f"{BASE_URL}/v1/systemone", data=body, headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=30) as res:
        return json.load(res)


def main() -> None:
    lines = (Path(__file__).parent / "leads.jsonl").read_text().splitlines()
    leads = [json.loads(line) for line in lines if line.strip()]
    ranked = []
    agree = 0
    engine = "unknown"
    for lead in leads:
        out = judge(lead)
        engine = out.get("engine", {}).get("kind", engine)
        stage, segment, kind = (out["answers"][k] for k in ("stage", "segment", "kind"))
        # stage["score"] is the expected position on the 0..3 scale, already a smooth value.
        stage_points = stage["score"] / (len(STAGES) - 1) * 70
        points = round(stage_points + SEGMENT_POINTS.get(segment["choice"], 0))
        is_pitch = kind["choice"] == "vendor_pitch" and kind["confidence"] >= PITCH_MIN_CONFIDENCE
        label = "junk" if is_pitch else grade(points)
        review = segment["confidence"] < REVIEW_BELOW or kind["confidence"] < REVIEW_BELOW or stage["ood"] >= 0.6
        agree += label == lead["expected"]
        ranked.append((-1 if label == "junk" else points, lead, label, review))
    ranked.sort(key=lambda r: r[0], reverse=True)
    for points, lead, label, review in ranked:
        flag = "  [check by hand]" if review else ""
        miss = "" if label == lead["expected"] else f"   (labelled {lead['expected']})"
        print(f"{lead['id']}  {label:<5} {max(points, 0):>3} pts  {lead['company']}{flag}{miss}")
    print(f"\nengine={engine}  agrees with the hand labels on {agree}/{len(leads)} sample leads")


if __name__ == "__main__":
    main()
