#!/usr/bin/env python3
"""Compute Run 1 baseline time, token, and cost metrics for Spec #15 / PR #28."""
import datetime
import glob
import json
import os
import re
from collections import defaultdict

SESSIONS_DIR = "/Users/jirigrill/.local/share/opencode/sandcastle-sessions"
TASKS_DIR = "/Users/jirigrill/.gemini/antigravity-cli/brain/911fc797-d475-4b54-a27e-b011430a6c2d/.system_generated/tasks"
OUT_JSON = "/Users/jirigrill/.gemini/antigravity-cli/brain/911fc797-d475-4b54-a27e-b011430a6c2d/scratch/baseline-spec-15-run1/metrics-run1.json"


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
    elif "use the websearch tool once" in p_low:
        ticket = "diagnostic"
        role = "diagnostic"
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


def main():
    files = sorted(glob.glob(os.path.join(SESSIONS_DIR, "*.json")))
    rows = []
    for f in files:
        d = json.load(open(f))
        info = d.get("info", {})
        loc = (info.get("location") or {}).get("directory", "")
        if "mountain-panorama" not in loc:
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

        # Count assistant turns and tool calls
        asst_turns = sum(1 for m in msgs if m.get("type") == "assistant")
        tool_calls = 0
        for m in msgs:
            for c in m.get("content", []) if isinstance(m.get("content"), list) else []:
                if isinstance(c, dict) and c.get("type") in ("tool-invocation", "tool_use", "tool"):
                    tool_calls += 1

        rows.append({
            "id": info.get("id"),
            "t0": t0,
            "t1": t1,
            "start": datetime.datetime.fromtimestamp(t0 / 1000.0).strftime("%Y-%m-%d %H:%M:%S") if t0 else "",
            "end": datetime.datetime.fromtimestamp(t1 / 1000.0).strftime("%Y-%m-%d %H:%M:%S") if t1 else "",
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
            "title": info.get("title") or "",
            "prompt_head": first_prompt[:120].replace("\n", " "),
        })

    rows.sort(key=lambda r: r["t0"])

    # Mark merged-attempt vs aborted/retried attempts vs diagnostic:
    # - #16: final merged attempt started at 11:56:28 (commit b1fdf60 at 12:03:50)
    # - #19: final merged attempt started at 15:51:19 (earlier 14:36 attempt hit mimo-v2.6-flash 600s timeout)
    # - #18: final merged attempt started at 17:46:16 (earlier 12:24..16:53 attempts were aborted/reset)
    for r in rows:
        if r["role"] == "diagnostic":
            r["attempt"] = "diagnostic"
            continue
        aborted = False
        if r["ticket"] == "#16" and r["start"] < "2026-12-07 11:55:00":
            aborted = True
        elif r["ticket"] == "#19" and r["start"] < "2026-12-07 15:50:00":
            aborted = True
        elif r["ticket"] == "#18" and r["start"] < "2026-12-07 17:40:00":
            aborted = True
        r["attempt"] = "aborted_or_retried" if aborted else "merged"

    rows = [r for r in rows if r["attempt"] != "diagnostic"]

    # Print full chronological listing for verification
    print(f"Total sessions: {len(rows)}")
    print("\n=== ALL SESSIONS (CHRONOLOGICAL) ===")
    for i, r in enumerate(rows, 1):
        flag = "RET" if r["attempt"] != "merged" else "MRG"
        print(
            f"{i:2d}. [{flag}] {r['start'][11:]}..{r['end'][11:]} ({r['dur_s']:6.1f}s) | "
            f"{r['ticket']:12s} | {r['role']:10s} | {r['model']:20s} | "
            f"in={r['input']:7d} out={r['output']:6d} reas={r['reasoning']:6d} cr={r['cache_read']:8d} | {r['title'][:40]}"
        )

    def agg(subset):
        # Compute union of intervals for wall-clock within subset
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
        }

    print("\n=== BY TICKET (MERGED ATTEMPT ONLY) ===")
    order = ["#16", "#17", "#20", "#19", "#21", "#18", "#23", "#22", "pr-body", "final-review", "final-fix"]
    by_ticket_merged = {}
    for t in order:
        sub = [r for r in rows if r["ticket"] == t and r["attempt"] == "merged"]
        a = agg(sub)
        by_ticket_merged[t] = a
        print(
            f"{t:12s} | ses={a['sessions']:2d} | wall={a['wall_time_s']/60:5.1f}m | agt={a['agent_time_s']/60:5.1f}m | "
            f"tot={a['total_tokens']/1e6:6.2f}M (uncached={a['uncached_tokens']/1e3:6.1f}k, out={a['output']/1e3:5.1f}k, reas={a['reasoning']/1e3:5.1f}k, cr={a['cache_read']/1e6:5.2f}M)"
        )

    print("\n=== ABORTED / RETRIED ATTEMPTS ===")
    by_ticket_aborted = {}
    for t in ["#16", "#19", "#18"]:
        sub = [r for r in rows if r["ticket"] == t and r["attempt"] != "merged"]
        a = agg(sub)
        by_ticket_aborted[t] = a
        print(
            f"{t:12s} | ses={a['sessions']:2d} | wall={a['wall_time_s']/60:5.1f}m | agt={a['agent_time_s']/60:5.1f}m | "
            f"tot={a['total_tokens']/1e6:6.2f}M (uncached={a['uncached_tokens']/1e3:6.1f}k, out={a['output']/1e3:5.1f}k, reas={a['reasoning']/1e3:5.1f}k, cr={a['cache_read']/1e6:5.2f}M)"
        )

    print("\n=== BY ROLE (ALL vs MERGED) ===")
    for label, pred in [("ALL", lambda r: True), ("MERGED", lambda r: r["attempt"] == "merged")]:
        print(f"--- {label} ---")
        roles = sorted(set(r["role"] for r in rows))
        for role in roles:
            sub = [r for r in rows if r["role"] == role and pred(r)]
            if not sub:
                continue
            a = agg(sub)
            print(
                f"{role:12s} | ses={a['sessions']:2d} | agt={a['agent_time_s']/60:5.1f}m | "
                f"tot={a['total_tokens']/1e6:6.2f}M (uncached={a['uncached_tokens']/1e3:6.1f}k, out={a['output']/1e3:5.1f}k, reas={a['reasoning']/1e3:5.1f}k)"
            )

    print("\n=== BY MODEL (ALL) ===")
    for model in sorted(set(r["model"] for r in rows)):
        sub = [r for r in rows if r["model"] == model]
        a = agg(sub)
        print(
            f"{model:22s} | ses={a['sessions']:2d} | agt={a['agent_time_s']/60:5.1f}m | "
            f"tot={a['total_tokens']/1e6:6.2f}M (in={a['input']/1e3:6.1f}k, out={a['output']/1e3:5.1f}k, reas={a['reasoning']/1e3:5.1f}k, cr={a['cache_read']/1e6:5.2f}M)"
        )

    tot_all = agg(rows)
    tot_mrg = agg([r for r in rows if r["attempt"] == "merged"])
    tot_ret = agg([r for r in rows if r["attempt"] != "merged"])
    print("\n=== GRAND TOTALS ===")
    for name, a in [("ALL EXPORTED", tot_all), ("MERGED ONLY", tot_mrg), ("RETRIED/ABORTED", tot_ret)]:
        print(
            f"{name:16s} | ses={a['sessions']:2d} | wall={a['wall_time_s']/60:5.1f}m | agt={a['agent_time_s']/60:5.1f}m | "
            f"tot={a['total_tokens']/1e6:6.2f}M | in={a['input']/1e6:5.2f}M | out={a['output']/1e3:6.1f}k | reas={a['reasoning']/1e3:6.1f}k | cr={a['cache_read']/1e6:6.2f}M | cost=${a['cost']}"
        )

    # Scan task logs for idle timeouts (unexported killed sessions)
    timeouts = []
    for path in sorted(glob.glob(os.path.join(TASKS_DIR, "task-*.log"))):
        txt = open(path, errors="ignore").read()
        for line in txt.splitlines():
            if "AgentIdleTimeoutError" in line or "idle for" in line or "timed out" in line.lower():
                timeouts.append((os.path.basename(path), line.strip()))
    print("\n=== TIMEOUT EVENTS IN TASK LOGS ===")
    for fn, line in timeouts:
        print(f"  {fn}: {line}")

    out = {
        "generated_at": datetime.datetime.now().isoformat(),
        "baseline_tag": "baseline/spec-15-run1",
        "mountain_panorama_commit": "0a78a88fdbbba7612c8af6b9185bad53ff835f8f",
        "sandcastle_runner_commit": "54328ad5ef1d5ae0b5ac91a822a26d2cde8f40ff",
        "totals": {"all_exported": tot_all, "merged_only": tot_mrg, "retried_aborted": tot_ret},
        "by_ticket_merged": by_ticket_merged,
        "by_ticket_aborted": by_ticket_aborted,
        "timeout_events": timeouts,
        "sessions": rows,
    }
    with open(OUT_JSON, "w") as fp:
        json.dump(out, fp, indent=2)
    print(f"\nWrote {OUT_JSON}")


if __name__ == "__main__":
    main()
