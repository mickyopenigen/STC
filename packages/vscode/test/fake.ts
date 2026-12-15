import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HostToCanvas } from '@stc/canvas';
import { Session, type SessionDoc } from '../src/session.js';

export const MODELS = join(import.meta.dirname, '../../../examples/retail-lending/models');
export const exampleText = (rel: string): string => readFileSync(join(MODELS, rel), 'utf8');

/** A TextDocument stand-in whose undo stack, like VS Code's, gets one entry per edit. */
export class FakeDoc implements SessionDoc {
  version = 1;
  edits = 0;
  saves = 0;
  undoStack: string[] = [];
  redoStack: string[] = [];
  constructor(public text: string) {}
  getText(): string {
    return this.text;
  }
  async edit(start: number, end: number, text: string): Promise<boolean> {
    this.undoStack.push(this.text);
    this.redoStack = [];
    this.set(this.text.slice(0, start) + text + this.text.slice(end));
    this.edits++;
    this.saves++;
    return true;
  }
  /** An external change (typing in the text editor, git checkout, a CLI write). */
  set(text: string): void {
    this.text = text;
    this.version++;
  }
  undo(): void {
    this.redoStack.push(this.text);
    this.set(this.undoStack.pop()!);
  }
  redo(): void {
    this.undoStack.push(this.text);
    this.set(this.redoStack.pop()!);
  }
}

export function session(text: string) {
  const doc = new FakeDoc(text);
  const posted: HostToCanvas[] = [];
  const s = new Session(doc, (m) => posted.push(m), async () => undefined);
  return { doc, posted, s };
}
