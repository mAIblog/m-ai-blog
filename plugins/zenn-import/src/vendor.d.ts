// Minimal types for turndown (the plugin runs without the DOM lib; linkedom provides the nodes).
declare module 'turndown' {
  export interface TurndownNode {
    nodeName: string;
    nodeType: number;
    textContent: string | null;
    parentNode: TurndownNode | null;
    nextSibling: TurndownNode | null;
    childNodes: ArrayLike<TurndownNode>;
    getAttribute(name: string): string | null;
    hasAttribute(name: string): boolean;
    querySelector(selector: string): TurndownNode | null;
    querySelectorAll(selector: string): ArrayLike<TurndownNode>;
    closest(selector: string): TurndownNode | null;
    cloneNode(deep: boolean): TurndownNode;
    remove(): void;
    classList: { contains(name: string): boolean };
  }

  export interface Options {
    headingStyle?: 'setext' | 'atx';
    hr?: string;
    bulletListMarker?: '-' | '+' | '*';
    codeBlockStyle?: 'indented' | 'fenced';
    fence?: string;
    emDelimiter?: '_' | '*';
    strongDelimiter?: '__' | '**';
    linkStyle?: 'inlined' | 'referenced';
    br?: string;
  }

  export type Filter = string | string[] | ((node: TurndownNode, options: Options) => boolean);

  export interface Rule {
    filter: Filter;
    replacement: (content: string, node: TurndownNode, options: Options) => string;
  }

  export default class TurndownService {
    constructor(options?: Options);
    addRule(key: string, rule: Rule): this;
    remove(filter: Filter): this;
    escape(text: string): string;
    turndown(input: string | TurndownNode): string;
  }
}
