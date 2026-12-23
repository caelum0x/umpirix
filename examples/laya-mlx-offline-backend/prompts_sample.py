"""Neutral sample prompts for the two benchmark scripts.

These are made-up everyday decisions. They show the three question types
(``noul``, ``score``, ``choice``) and are not real data. For numbers that say
something about your own use, replace them with decisions from your own
product: same keys, any number of prompts.
"""

from __future__ import annotations

MODEL = "jev-latest"

TICKETS = {
    "refund": "I was charged twice for my October invoice. Please send one payment back.",
    "login": "The reset link in your mail says it has expired, even right after I ask for it.",
    "praise": "Just wanted to say the new export is great. It saves me an hour every week.",
    "outage": "Nobody in our team can open the dashboard since 9 this morning. Orders are waiting.",
    "question": "Is there a way to change the language of the weekly report?",
}


def _ticket_questions() -> dict:
    return {
        "department": {
            "type": "choice",
            "instructions": "Which team should answer the message in `ticket`?",
            "criteria": {
                "billing": "Payments, invoices and refunds",
                "technical": "Something is broken or cannot be reached",
                "product": "Questions, wishes and feedback about features",
            },
        },
        "urgency": {
            "type": "score",
            "instructions": "How urgent is the message in `ticket`?",
            "criteria": [
                "No answer needed",
                "Answer within a week",
                "Answer within a day",
                "Answer within the hour",
            ],
        },
        "needs_human": {
            "type": "noul",
            "instructions": "Does the message in `ticket` need a person to act on it?",
        },
    }


def sample_prompts() -> list[dict]:
    """The sample prompts that the benchmark scripts send to every backend."""
    return [
        {
            "id": f"ticket-{name}",
            "model": MODEL,
            "state": {"ticket": text},
            "questions": _ticket_questions(),
        }
        for name, text in TICKETS.items()
    ]
