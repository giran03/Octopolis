// Text with the characters a search matched marked, and an optional muted start (a folder before a name).
import { createMemo, For, type JSX } from "solid-js";

export function Highlight(props: { text: string; positions?: readonly number[]; dimUntil?: number }): JSX.Element {
  const runs = createMemo(() => {
    const text = props.text;
    const marks = new Set(props.positions ?? []);
    const dimUntil = props.dimUntil ?? 0;
    const out: { text: string; kind: "plain" | "dim" | "hit" }[] = [];
    let curText = "";
    let curKind: "plain" | "dim" | "hit" | null = null;
    for (let i = 0; i < text.length; i++) {
      const kind: "plain" | "dim" | "hit" = marks.has(i) ? "hit" : i < dimUntil ? "dim" : "plain";
      if (kind === curKind) {
        curText += text[i];
      } else {
        if (curKind !== null) out.push({ text: curText, kind: curKind });
        curKind = kind;
        curText = text[i];
      }
    }
    if (curKind !== null) out.push({ text: curText, kind: curKind });
    return out;
  });
  return (
    <span>
      <For each={runs()}>
        {(r) => (r.kind === "hit" ? <mark>{r.text}</mark> : r.kind === "dim" ? <span class="palette-dim">{r.text}</span> : r.text)}
      </For>
    </span>
  );
}
