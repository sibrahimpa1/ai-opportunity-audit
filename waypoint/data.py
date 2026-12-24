"""Synthetic engagement: Halden Facilities, a made-up commercial cleaning company with
140 staff across three offices. The sources are what a consultant collects in week one:
SOPs, interview notes, a volume sheet and the tool list. No real people or companies."""

import math

CLIENT = {"name": "Halden Facilities", "what": "Commercial cleaning for offices and clinics", "staff": 140, "offices": 3}
PEOPLE = {
    "alex": {"name": "Alex Morgan", "title": "AI consultant", "role": "consultant"},
    "rita": {"name": "Rita Ames", "title": "Operations Director, Halden", "role": "client"},
}

# Defaults the consultant can change under Settings; every score is recomputed from them.
SETTINGS = {
    "loaded_rate": 38,          # $ per staff hour, salary plus overheads
    "day_rate": 800,            # $ per build day
    "sprint_days": 12,          # build days available in each 30-day sprint
    "min_hours": 4,             # below this many hours a month, leave the step as it is
    "weights": {"decision": 30, "inputs": 25, "systems": 20, "volume": 25},
    # hours a month each role has for this work (HRS-1)
    "staff": {"Coordinator": 64, "Operations Director": 6, "Finance": 46, "Scheduler": 42, "Supervisors": 8, "Site leads": 24, "Office": 10},
}

# What each kind of solution automates, how long it takes to build, and what it costs to run.
PICKS = {
    "workflow": {"label": "Rule-based workflow", "share": 0.9, "base_days": 2, "run_year": 300, "share_range": [0.75, 0.97], "days_range": [0.8, 1.4]},
    "agent": {"label": "Claude agent, person reviews", "share": 0.7, "base_days": 5, "run_per_item": 0.05, "share_range": [0.45, 0.85], "days_range": [0.9, 1.8]},
    "assist": {"label": "AI drafts, person decides", "share": 0.4, "base_days": 3, "run_per_item": 0.03, "share_range": [0.2, 0.55], "days_range": [0.9, 1.5]},
    "leave": {"label": "Leave as it is", "share": 0.0, "base_days": 0, "run_year": 0},
}

TOOLS = {
    "HubSpot": {"api": True, "what": "CRM: leads, quotes, clients"},
    "Xero": {"api": True, "what": "Accounting: invoices, bank feed"},
    "Deputy": {"api": True, "what": "Rostering and timesheets"},
    "Gmail": {"api": True, "what": "Shared inboxes"},
    "Google Sheets": {"api": True, "what": "Price sheet, stock counts"},
    "WhatsApp": {"api": True, "what": "Staff messages (Business API)"},
    "Supplier portal": {"api": False, "what": "Ordering cleaning supplies; web form only"},
    "Paper forms": {"api": False, "what": "Weekly stock counts at each site"},
}

# Where a blueprint reads and writes, for its n8n file: the API address, the list in the answer, the field that names an item
# and the credential. A system that isn't here has no API, so a person enters the result.
API = {
    "HubSpot": {"url": "https://api.hubapi.com/crm/v3/objects/deals", "list": "results", "id": "id", "key": "Private app token, with deals read and write"},
    "Xero": {"url": "https://api.xero.com/api.xro/2.0/Invoices", "list": "Invoices", "id": "InvoiceID", "key": "OAuth app and tenant id, with accounting transactions"},
    "Deputy": {"url": "https://YOUR-COMPANY.deputy.com/api/v1/resource/Timesheet", "list": "", "id": "Id", "key": "Permanent token and your Deputy address"},
    "Google Sheets": {"url": "https://sheets.googleapis.com/v4/spreadsheets/YOUR-SHEET-ID/values/A:Z", "list": "values", "id": "", "key": "Google sign-in and the sheet id"},
    "Gmail": {"url": "", "list": "", "id": "id", "key": "Google sign-in for the shared inbox"},
    "WhatsApp": {"url": "https://graph.facebook.com/v21.0/YOUR-PHONE-ID/messages", "list": "", "id": "messages[0].id", "key": "Business API token and phone number id"},
}

# Steps with their own trigger. Everything else starts when the step before it is done, or at any time.
ARRIVALS = {"S-05": "spread", "S-06": "monthly", "S-06b": "monthly", "S-07": "spread", "S-08": "spread", "S-11": "weekly", "S-12": "weekly", "S-13": "weekly"}

SOURCES = {
    "SOP-1": {"title": "SOP: New client quotes", "kind": "SOP", "lines": [
        "Quote requests arrive in the sales@ inbox from the website form and from emails.",
        "The coordinator reads each request and copies the site address, floor area, rooms and cleaning frequency into HubSpot.",
        "Requests often leave out the floor area, so the coordinator emails the client to ask.",
        "A site visit is booked for every request over 500 square metres.",
        "The quote is priced from the price sheet in Google Sheets: rate per square metre by frequency, plus extras.",
        "Discounts over 10% need the operations director's approval.",
        "When the client signs, the coordinator creates the client in Xero and the sites in Deputy.",
    ]},
    "SOP-2": {"title": "SOP: Invoicing and collections", "kind": "SOP", "lines": [
        "On the first working day of the month, finance exports completed shifts from Deputy.",
        "Invoices are built in Xero from the shift export, one per client site.",
        "Overdue invoices are chased at 7, 14 and 30 days by email, then by phone.",
        "Payments arrive by bank transfer and are matched to invoices in Xero by hand.",
        "Any payment that doesn't match an invoice is checked against the bank statement and the client's remittance email.",
    ]},
    "SOP-3": {"title": "SOP: Rostering", "kind": "SOP", "lines": [
        "Staff ask for shift swaps on WhatsApp. The scheduler checks the other cleaner is free and qualified for the site, then updates Deputy.",
        "Sick calls come in by phone or WhatsApp, often before 6am.",
        "Timesheets are approved weekly in Deputy by the area supervisors.",
    ]},
    "SOP-4": {"title": "SOP: Supplies", "kind": "SOP", "lines": [
        "Site leads count stock on a paper form every Friday.",
        "The office enters the counts into a Google Sheet and reorders from the supplier portal when stock is low.",
    ]},
    "INT-1": {"title": "Interview: Rita Ames, Operations Director", "kind": "Interview", "lines": [
        "Rita: Quotes are our bottleneck. We get about 85 quote requests a month and each one takes the coordinator around 12 minutes just to read and key in.",
        "Rita: Pricing is mechanical once the details are in. It's the price sheet, about 25 minutes a quote with the extras.",
        "Rita: I approve the big discounts myself. That has to stay with me, it depends on the client.",
        "Rita: Sick cover is the one that keeps me up at night. Finding cover is a judgement call: who is close, who is trained for a clinic, who has done too many hours.",
        "Rita: We get about 45 sick calls a month and each one is 20 minutes of phoning around.",
    ]},
    "INT-2": {"title": "Interview: Ben Ortiz, Finance", "kind": "Interview", "lines": [
        "Ben: Invoicing day is about 140 invoices, maybe 6 minutes each once the export is clean.",
        "Ben: I chase about 60 overdue invoices a month. Writing the emails takes 15 minutes each because I look up what was agreed.",
        "Ben: Matching payments is around 150 a month, 4 minutes each. Clients pay two invoices in one transfer and I have to work out which.",
        "Ben: The bank details and remittances are sensitive, so I don't want anything paying or refunding on its own.",
    ]},
    "INT-3": {"title": "Interview: Joy Kim, Scheduler", "kind": "Interview", "lines": [
        "Joy: Shift swaps are constant, around 220 a month on WhatsApp. Each takes me about 6 minutes to check and update.",
        "Joy: Most swaps are simple, both cleaners know the site. The rule is they must be inducted for that site.",
        "Joy: Supply orders are about 12 a month and take 30 minutes in the portal because it has no bulk upload.",
        "Joy: Stock counts are on paper because the sites have no tablets.",
    ]},
    "HRS-1": {"title": "Sheet: Hours each role has for this work", "kind": "Sheet", "lines": [
        "Coordinator: 64 hours.",
        "Operations Director: 6 hours.",
        "Finance, Ben: 46 hours.",
        "Scheduler, Joy: 42 hours.",
        "Area supervisors, all three: 8 hours.",
        "Site leads together: 24 hours.",
        "Office: 10 hours.",
    ]},
}


def number(v):
    """A real, finite number: not a bool, NaN, or a whole number too large to calculate with."""
    try:
        return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
    except OverflowError:
        return False
