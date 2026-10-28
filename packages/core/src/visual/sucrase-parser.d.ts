// Sucrase's tokenizer is not part of its typed public entry point; these are the parts we use.
// It is the same tokenizer `transform` runs, so the visual editor sees exactly what the build sees.
declare module "sucrase/dist/parser/index.js" {
  export interface SucraseToken {
    type: number;
    start: number;
    end: number;
  }
  export function parse(input: string, isJSXEnabled: boolean, isTypeScriptEnabled: boolean, isFlowEnabled: boolean): { tokens: SucraseToken[] };
}
declare module "sucrase/dist/parser/tokenizer/types.js" {
  export const TokenType: Record<string, number>;
}
