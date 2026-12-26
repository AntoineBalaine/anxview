import { wrap, type PanelLine } from "./details";
import { colors, fit, paint } from "./render";

/** Return a horizontal border which starts with a label. */
export function border(label: string, width: number): string {
  return (label + "─".repeat(width)).slice(0, width);
}

/** Return one line of a window, with its side borders. */
export function framed(content: string): string {
  const side = paint("│", colors.blue);
  return `${side}  ${content}  ${side}`;
}

/** Surround lines which are already painted and padded to `inner` characters. */
export function frame(title: string, footer: string, content: string[], inner: number): string[] {
  const empty = framed(" ".repeat(inner));
  const lines = [paint(`╭${border(`─ ${title} `, inner + 4)}╮`, colors.blue), empty];
  for (const line of content) lines.push(framed(line));
  const label = footer ? `─ ${footer} ` : "";
  lines.push(empty, paint(`╰${border(label, inner + 4)}╯`, colors.blue));
  return lines;
}

/** Return the text which draws a window in the middle of the screen, over what is already there. */
export function overlay(lines: string[], windowWidth: number, width: number, height: number): string {
  const left = Math.max(0, Math.floor((width - windowWidth) / 2)) + 1;
  const top = Math.max(0, Math.floor((height - lines.length) / 2)) + 1;
  let output = "";
  for (let index = 0; index < lines.length && top + index <= height; index++) {
    output += `\x1b[${top + index};${left}H${lines[index]}`;
  }
  return output;
}

/** Return the width of the question window, borders included. */
export function questionWidth(width: number): number {
  return Math.min(width, 70);
}

/** Return the lines of the window which asks the user to confirm an action. */
export function formatQuestion(question: string, width: number): string[] {
  const inner = questionWidth(width) - 6;
  const wrapped: PanelLine[] = [];
  wrap(question, inner, "", "0", wrapped);
  const content: string[] = [];
  for (const line of wrapped) content.push(fit(line.text, inner));
  content.push(" ".repeat(inner));
  content.push(paint("y", colors.yellow) + fit(" yes    any other key cancels", inner - 1));
  return frame("Confirm", "", content, inner);
}
