#!/usr/bin/env python3
"""Compute Run 2 time, token, tool-call, and waste metrics for Spec #15 / PR #29."""
import datetime
import glob
import json
import os
import re
from collections import Counter

SESSIONS_DIR = "/Users/jirigrill/.local/share/opencode/sandcastle-sessions"
STDOUT_LOG = "/Users/jirigrill/Developer/sandcastle-runner/retro/spec-15-run2/run2-stdout.log"
OUT_JSON = "/Users/jirigrill/Developer/sandcastle-runner/retro/spec-15-run2/metrics-run2.json"

CLEAN_RUN2_START = "2026-12-10 22:13:00"


def classify_session(info, first_prompt):
    loc = (info.get("location") or {}).get("directory", "")
    model = (info.get("model") or {}).get("id", "unknown")
    m = re.search(r"ticket-(\d+)", loc)
    if m:
        ticket = f"#{m.group(1)}"
    else:
        if "Fix all issues raised by the final full-branch code review" in first_prompt:
            ticket = "final-fix"
        elif "PR description" in first_prompt or "pull request" in first_prompt.lower()[:300]:
            ticket = "pr-body"
        elif "full-branch" in first_prompt.lower() or "integration/spec-15" in first_prompt[:500]:
            ticket = "final-review"
        else:
            ticket = "main-other"

    p_low = first_prompt[:600].lower()
    if ticket == "pr-body":
        role = "pr-body"
    elif ticket == "final-fix":
        role = "final-fix"
    elif "resolve the git merge conflicts" in p_low:
        role = "merge-fix"
    elif "synthesize the final consensus review verdict" in p_low:
        role = "consensus"
    elif "participating in a two-verifier" in p_low:
        role = "debate"
    elif "perform a final full-branch code review" in p_low or "tester & code reviewer (verifier)" in p_low:
        role = "verifier"
    elif "deepseek" in model:
        role = "builder"
    else:
        role = "other"

    return ticket, role


def extract_tools(msgs):
    counts = Counter()
    for m in msgs:
        for p in m.get("parts", []) if isinstance(m.get("parts"), list) else []:
            if isinstance(p, dict) and p.get("type") == "tool":
                name = p.get("tool") or p.get("name") or "unknown"
                counts[name] += 1
        for c in m.get("content", []) if isinstance(m.get("content"), list) else []:
            if isinstance(c, dict) and c.get("type") in ("tool-invocation", "tool_use", "tool"):
                name = c.get("toolName") or c.get("name") or c.get("tool") or "unknown"
                counts[name] += 1
    return dict(counts)


def main():
    files = sorted(glob.glob(os.path.join(SESSIONS_DIR, "*.json")))
    rows = []
    attempt1_rows = []
    for f in files:
        d = json.load(open(f))
        info = d.get("info", {})
        loc = (info.get("location") or {}).get("directory", "")
        if "mountain-panorama-run2" not in loc:
            continue
        msgs = d.get("messages", [])
        first_prompt = msgs[0].get("text", "") if msgs else ""
        ticket, role = classify_session(info, first_prompt)

        t0 = (info.get("time") or {}).get("created", 0)
        t1 = (info.get("time") or {}).get("idle") or (info.get("time") or {}).get("updated", 0)
        dur_s = (t1 - t0) / 1000.0 if t0 and t1 else 0.0
        tok = info.get("tokens") or {}
        cache = tok.get("cache") or {}
        inp = tok.get("input", 0) or 0
        outp = tok.get("output", 0) or 0
        reas = tok.get("reasoning", 0) or 0
        cr = cache.get("read", 0) or 0
        cw = cache.get("write", 0) or 0
        cost = info.get("cost", 0) or 0

        asst_turns = sum(1 for m in msgs if m.get("type") == "assistant")
        tool_counts = extract_tools(msgs)
        tool_calls = sum(tool_counts.values())
        start_str = datetime.datetime.fromtimestamp(t0 / 1000.0).strftime("%Y-%m-%d %H:%M:%S") if t0 else ""
        end_str = datetime.datetime.fromtimestamp(t1 / 1000.0).strftime("%Y-%m-%d %H:%M:%S") if t1 else ""

        row = {
            "id": info.get("id"),
            "t0": t0,
            "t1": t1,
            "start": start_str,
            "end": end_str,
            "dur_s": round(dur_s, 1),
            "ticket": ticket,
            "role": role,
            "model": (info.get("model") or {}).get("id", "unknown"),
            "outcome": info.get("outcome"),
            "cost": cost,
            "input": inp,
            "output": outp,
            "reasoning": reas,
            "cache_read": cr,
            "cache_write": cw,
            "total_tokens": inp + outp + reas + cr + cw,
            "uncached_tokens": inp + outp + reas + cw,
            "asst_turns": asst_turns,
            "tool_calls": tool_calls,
            "tool_counts": tool_counts,
            "title": info.get("title") or "",
        }
        if start_str < CLEAN_RUN2_START:
            row["attempt"] = "aborted_leakage_attempt1"
            attempt1_rows.append(row)
        else:
            rows.append(row)

    rows.sort(key=lambda r: r["t0"])
    attempt1_rows.sort(key=lambda r: r["t0"])

    # Classify clean Run 2 sessions into merged vs retried_aborted:
    # - #18: resumed via --resume-ticket (commits kept!), but earlier timeout attempts before 01:03:00
    #   included repeated verifications/debates whose run timed out at 22:58 and 01:03.
    #   Specifically:
    #   * #18 initial builder (22:29..22:38) produced commit a2f46fb which WAS preserved & built upon!
    #     Wait: for strict apples-to-apples with Run 1's "merged attempt only" (final uninterrupted attempt
    #     that led to merge):
    #     - #16: all sessions >= 22:13:00 -> merged
    #     - #17: all sessions -> merged
    #     - #19: pre-22:58 timeout attempt (< 22:59:00) vs final attempt (>= 22:59:00)
    #     - #21: all sessions -> merged
    #     - #20: pre-00:32 timeout attempts (< 00:32:00) vs final attempt (>= 00:32:00)
    #     - #18: pre-01:03 timeout attempts (< 01:03:00) vs final attempt (>= 01:03:00)
    #     - #23: pre-08:30 R2 Catch-22 failed 4-round attempt (< 08:30:00) vs final attempt (>= 08:30:00)
    #     - #22: pre-09:13 timeout attempts (< 09:13:00) vs final attempt (>= 09:13:00)
    #     - final-review / final-fix: both passes contributed real commits (pass 1 fixed waiting listener,
    #       pass 2 fixed 5 integration defects), so we mark pass 1 before port-4173 crash as merged too
    #       (or note both passes clearly). Let's mark all final-review/final-fix/pr-body as merged since
    #       both final-fix commits are in HEAD!
    for r in rows:
        retried = False
        if r["ticket"] == "#19" and r["start"] < "2026-12-10 22:59:00":
            retried = True
        elif r["ticket"] == "#20" and r["start"] < "2026-12-11 00:32:00":
            retried = True
        elif r["ticket"] == "#18" and r["start"] < "2026-12-11 01:03:00":
            retried = True
        elif r["ticket"] == "#23" and r["start"] < "2026-12-11 08:30:00":
            retried = True
        elif r["ticket"] == "#22" and r["start"] < "2026-12-11 09:13:00":
            retried = True
        r["attempt"] = "retried_aborted" if retried else "merged"

    print(f"Attempt 1 (aborted remote leakage): {len(attempt1_rows)} sessions")
    print(f"Clean Run 2 sessions: {len(rows)}")
    print("\n=== ALL CLEAN RUN 2 SESSIONS (CHRONOLOGICAL) ===")
    for i, r in enumerate(rows, 1):
        flag = "RET" if r["attempt"] != "merged" else "MRG"
        print(
            f"{i:3d}. [{flag}] {r['start'][11:]}..{r['end'][11:]} ({r['dur_s']:6.1f}s) | "
            f"{r['ticket']:12s} | {r['role']:10s} | {r['model']:20s} | "
            f"tot={r['total_tokens']/1e6:5.2f}M unc={r['uncached_tokens']/1e3:6.1f}k | tools={r['tool_counts']}"
        )

    def agg(subset):
        intervals = sorted((r["t0"], r["t1"]) for r in subset if r["t0"] and r["t1"])
        merged_iv = []
        for s, e in intervals:
            if not merged_iv or s > merged_iv[-1][1]:
                merged_iv.append([s, e])
            else:
                merged_iv[-1][1] = max(merged_iv[-1][1], e)
        wall_s = sum(e - s for s, e in merged_iv) / 1000.0
        return {
            "sessions": len(subset),
            "agent_time_s": round(sum(r["dur_s"] for r in subset), 1),
            "wall_time_s": round(wall_s, 1),
            "input": sum(r["input"] for r in subset),
            "output": sum(r["output"] for r in subset),
            "reasoning": sum(r["reasoning"] for r in subset),
            "cache_read": sum(r["cache_read"] for r in subset),
            "cache_write": sum(r["cache_write"] for r in subset),
            "total_tokens": sum(r["total_tokens"] for r in subset),
            "uncached_tokens": sum(r["uncached_tokens"] for r in subset),
            "cost": sum(r["cost"] for r in subset),
            "asst_turns": sum(r["asst_turns"] for r in subset),
            "tool_calls": sum(r["tool_calls"] for r in subset),
        }

    print("\n=== BY TICKET (MERGED ATTEMPT ONLY) ===")
    order = ["#16", "#17", "#19", "#21", "#20", "#18", "#23", "#22", "final-review", "final-fix", "pr-body"]
    by_ticket_merged = {}
    for t in order:
        sub = [r for r in rows if r["ticket"] == t and r["attempt"] == "merged"]
        a = agg(sub)
        by_ticket_merged[t] = a
        print(
            f"{t:12s} | ses={a['sessions']:2d} | wall={a['wall_time_s']/60:5.1f}m | agt={a['agent_time_s']/60:5.1f}m | "
            f"tot={a['total_tokens']/1e6:6.2f}M (unc={a['uncached_tokens']/1e3:6.1f}k, out={a['output']/1e3:5.1f}k, reas={a['reasoning']/1e3:5.1f}k, cr={a['cache_read']/1e6:5.2f}M)"
        )

    print("\n=== RETRIED / ABORTED (CLEAN RUN 2) ===")
    by_ticket_retried = {}
    for t in ["#19", "#20", "#18", "#23", "#22"]:
        sub = [r for r in rows if r["ticket"] == t and r["attempt"] != "merged"]
        a = agg(sub)
        by_ticket_retried[t] = a
        print(
            f"{t:12s} | ses={a['sessions']:2d} | wall={a['wall_time_s']/60:5.1f}m | agt={a['agent_time_s']/60:5.1f}m | "
            f"tot={a['total_tokens']/1e6:6.2f}M (unc={a['uncached_tokens']/1e3:6.1f}k)"
        )

    print("\n=== BY ROLE (ALL vs MERGED) ===")
    for label, pred in [("ALL", lambda r: True), ("MERGED", lambda r: r["attempt"] == "merged")]:
        print(f"--- {label} ---")
        for role in sorted(set(r["role"] for r in rows)):
            sub = [r for r in rows if r["role"] == role and pred(r)]
            if not sub:
                continue
            a = agg(sub)
            print(
                f"{role:12s} | ses={a['sessions']:2d} | agt={a['agent_time_s']/60:5.1f}m | "
                f"tot={a['total_tokens']/1e6:6.2f}M (unc={a['uncached_tokens']/1e3:6.1f}k, out={a['output']/1e3:5.1f}k, reas={a['reasoning']/1e3:5.1f}k)"
            )

    print("\n=== BY MODEL (ALL CLEAN RUN 2) ===")
    for model in sorted(set(r["model"] for r in rows)):
        sub = [r for r in rows if r["model"] == model]
        a = agg(sub)
        print(
            f"{model:22s} | ses={a['sessions']:2d} | agt={a['agent_time_s']/60:5.1f}m | "
            f"tot={a['total_tokens']/1e6:6.2f}M (in={a['input']/1e3:6.1f}k, out={a['output']/1e3:5.1f}k, reas={a['reasoning']/1e3:5.1f}k, cr={a['cache_read']/1e6:5.2f}M)"
        )

    # Builder shell-only audit across all Builder sessions
    builder_tools = Counter()
    builder_sessions = [r for r in rows if r["role"] in ("builder", "final-fix", "merge-fix")]
    for r in builder_sessions:
        builder_tools.update(r["tool_counts"])
    print(f"\n=== BUILDER SHELL-ONLY AUDIT ({len(builder_sessions)} sessions) ===")
    print("Tools:", dict(builder_tools))

    # Timeout & gate events from stdout log
    timeouts = []
    gate_fails = []
    if os.path.exists(STDOUT_LOG):
        for line in open(STDOUT_LOG, errors="ignore"):
            s = line.strip()
            if "Agent idle for 600 seconds" in s:
                timeouts.append(s)
            elif "Deterministic gate failed" in s:
                gate_fails.append(s)
    print(f"\n=== TIMEOUTS ({len(timeouts)}) & GATE FAILS ({len(gate_fails)}) ===")
    for t in timeouts:
        print("  TIMEOUT:", t)
    for g in gate_fails:
        print("  GATE:", g)

    tot_all = agg(rows)
    tot_mrg = agg([r for r in rows if r["attempt"] == "merged"])
    tot_ret = agg([r for r in rows if r["attempt"] != "merged"])
    tot_att1 = agg(attempt1_rows)
    print("\n=== GRAND TOTALS (CLEAN RUN 2) ===")
    for name, a in [("ALL CLEAN RUN 2", tot_all), ("MERGED ONLY", tot_mrg), ("RETRIED/ABORTED", tot_ret), ("ATTEMPT 1 LEAK", tot_att1)]:
        print(
            f"{name:16s} | ses={a['sessions']:3d} | wall={a['wall_time_s']/60:5.1f}m | agt={a['agent_time_s']/60:5.1f}m | "
            f"tot={a['total_tokens']/1e6:6.2f}M | unc={a['uncached_tokens']/1e6:5.2f}M | in={a['input']/1e6:5.2f}M | out={a['output']/1e3:6.1f}k | reas={a['reasoning']/1e3:6.1f}k | cr={a['cache_read']/1e6:5.2f}M"
        )

    out = {
        "generated_at": datetime.datetime.now().isoformat(),
        "branch": "integration/spec-15-run2",
        "totals": {
            "all_clean_run2": tot_all,
            "merged_only": tot_mrg,
            "retried_aborted": tot_ret,
            "aborted_attempt1_leakage": tot_att1,
        },
        "builder_shell_only_tools": dict(builder_tools),
        "by_ticket_merged": by_ticket_merged,
        "by_ticket_retried": by_ticket_retried,
        "timeout_events": timeouts,
        "gate_fail_events": gate_fails,
        "sessions": rows,
        "attempt1_sessions": attempt1_rows,
    }
    with open(OUT_JSON, "w") as fp:
        json.dump(out, fp, indent=2)
    print(f"\nWrote {OUT_JSON}")


if __name__ == "__main__":
    main()
