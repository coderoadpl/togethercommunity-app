export type MigrationClass = 'additive-safe' | 'alone' | 'window' | 'unknown-needs-review';
export declare const migrationManifest: (
  journal: { entries: Array<{ idx: number; tag: string }> },
  declarations: Record<string, { class?: unknown }>,
) => Array<{ tag: string; class: MigrationClass }>;
