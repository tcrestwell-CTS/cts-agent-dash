/** Retain layout-specific settings that the general landing editor does not edit. */
export function mergeGroupLandingContent<T extends object>(saved: Record<string, unknown> | null | undefined, edited: T): T & Record<string, unknown> {
  return { ...saved, ...edited };
}