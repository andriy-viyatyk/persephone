import type { IAiMember } from "ai-vision";
import { toAgentMember, type IPersephoneAiMember } from "../../../../shared/ai-vision-call-policy";
import type { BrowserAgentGate, BrowserMemberTier } from "../../../editors/browser/BrowserAgentGate";

/** A browser-only descriptor row: the tier is REQUIRED (compile error without it). */
export interface IBrowserAiMember extends IPersephoneAiMember {
    readonly tier: BrowserMemberTier;
}

/** Strips `tier` together with `wait` / `sensitive`: agents do not see it (the member help states the rule in prose). */
export function toBrowserAgentMember(member: IBrowserAiMember): IAiMember {
    const { tier: _tier, ...rest } = member;
    return toAgentMember(rest);
}

const TIERS: ReadonlySet<string> = new Set(["open", "page", "test"]);

export interface IBrowserTierTable<Name extends string> {
    tierOf(member: Name): BrowserMemberTier;
    /** Asks the gate for the member's declared tier ("open" only constrains an agent caller). */
    require(gate: BrowserAgentGate, member: Name, agentCaller?: boolean): void;
}

/** Builds the lookup from the rows; throws at module load (like callWaitPolicy) for a missing, invalid or duplicate tier. */
export function browserTierTable<Name extends string>(owner: string, rows: readonly (IBrowserAiMember & { readonly name: Name })[]): IBrowserTierTable<Name> {
    const byName = new Map<string, BrowserMemberTier>();
    for (const row of rows) {
        if (!TIERS.has(row.tier as string)) throw new Error(`browser-member-tier: ${owner} row "${row.name}" has no valid tier.`);
        if (byName.has(row.name)) throw new Error(`browser-member-tier: ${owner} declares "${row.name}" twice.`);
        byName.set(row.name, row.tier);
    }
    const tierOf = (member: Name): BrowserMemberTier => {
        const tier = byName.get(member);
        if (!tier) throw new Error(`browser-member-tier: ${owner} has no tier for member "${member}".`);
        return tier;
    };
    return { tierOf, require: (gate, member, agentCaller) => gate.require(tierOf(member), agentCaller) };
}
