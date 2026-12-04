// Reviewed qualification pins. A document on disk is not a grant: add its exact path and SHA only after review.
export const CODE_TOOLS_ANTHROPIC_MODELS = Object.freeze(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] as const);
export type CodeToolsAnthropicModel = typeof CODE_TOOLS_ANTHROPIC_MODELS[number];
export function isCodeToolsAnthropicModel(model: unknown): model is CodeToolsAnthropicModel {
  return CODE_TOOLS_ANTHROPIC_MODELS.some(id => id === model);
}
export const CODE_TOOLS_SIGN_IN = Object.freeze({ name: '@cortexkit/pi-anthropic-auth', version: '2.6.0',
  identityHash: '89e3b46dea3effc0869555221bcb8029f24a6137aa468aa7ff9d9a5a63165ed1',
  providerId: 'anthropic', api: 'cortexkit-anthropic-messages' });
export const CODE_TOOLS_QUALIFICATION_PINS: Readonly<Partial<Record<CodeToolsAnthropicModel, Readonly<{ path: string; sha256: string }>>>> = Object.freeze({
  'claude-sonnet-5-5': Object.freeze({ path: 'docs/qualification/QUALIFICATION-20261202.json',
    sha256: '7f7fefc4f189270ae5e99d37adef458db706a33cf55e5808e0e7860907e90e79' }),
  // Parent-run 2026-12-03 (owner-approved main A): 3 known stream calls, 2 Docker round trips, cleanup confirmed.
  'claude-opus-5-5': Object.freeze({ path: 'docs/qualification/QUALIFICATION-claude-opus-5-5-20261203.json',
    sha256: 'f357c7ee19fb5a2938414be8cfd8aec7ddcf873431a4488166ebe41650cee59d' }),
  'claude-haiku-5-5': Object.freeze({ path: 'docs/qualification/QUALIFICATION-claude-haiku-5-5-20261203.json',
    sha256: '4024717771a1a6636a151759a893d316240a356392adf4d7f2dc130db8b16b02' }),
});
