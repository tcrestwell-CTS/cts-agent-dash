export const AGENCY_SIGNATURE = `Warm regards,

**Tim Crestwell**  
Owner | Crestwell Travel Services  
tcrestwell@crestwellgetaways.com | 888.508.6893`;

const CLOSING_BLOCK = /\n(?:[ \t]*(?:Warm|Best|Kind)?[ \t]*regards,?[ \t]*|[ \t]*Sincerely,?[ \t]*|[ \t]*Warmly,?[ \t]*|[ \t]*Best wishes,?[ \t]*)\n[\s\S]*$/i;
const AGENT_FOOTER = /\n(?:[ \t]*---[ \t]*\n)?[ \t]*\*?Terrance \(Agent 3\)[\s\S]*$/i;
const OWNER_SIGNATURE = /\n[ \t]*\*\*Tim Crestwell\*\*[\s\S]*$/i;

/** Ensure the saved draft has exactly one agency-controlled closing. */
export function enforceAgencySignature(draft: string): string {
  let body = draft.trim();
  body = body.replace(CLOSING_BLOCK, "");
  body = body.replace(AGENT_FOOTER, "");
  body = body.replace(OWNER_SIGNATURE, "");
  body = body.trimEnd();
  return `${body}\n\n${AGENCY_SIGNATURE}`;
}
