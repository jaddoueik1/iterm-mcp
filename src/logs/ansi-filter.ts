// Streaming terminal filter: retain SGR (colors/styles), printable Unicode, CR/LF/TAB.
// OSC/DCS/APC/PM/SOS and non-SGR CSI can perform terminal actions, so discard them.
export class AnsiFilter {
  private state: 'text' | 'escape' | 'csi' | 'string' | 'stringEscape' = 'text';
  private csi = '';
  push(input: string): string {
    const out: string[] = [];
    for (const c of input) {
      const n = c.codePointAt(0)!;
      switch (this.state) {
        case 'text':
          if (c === '\x1b') this.state = 'escape';
          else if (n === 0x9b) { this.state = 'csi'; this.csi = ''; }
          else if ([0x90, 0x98, 0x9d, 0x9e, 0x9f].includes(n)) this.state = 'string';
          else if ((n >= 32 && !(n >= 0x7f && n <= 0x9f)) || c === '\n' || c === '\r' || c === '\t') out.push(c);
          break;
        case 'escape':
          if (c === '[') { this.state = 'csi'; this.csi = ''; }
          else if (']PX^_'.includes(c)) this.state = 'string';
          else if (n >= 0x30 && n <= 0x7e) this.state = 'text';
          break;
        case 'csi':
          if (n >= 0x40 && n <= 0x7e) {
            if (c === 'm' && /^[0-9;:]{0,128}$/.test(this.csi)) out.push(`\x1b[${this.csi}m`);
            this.state = 'text'; this.csi = '';
          } else if (this.csi.length < 129) this.csi += c;
          break;
        case 'string':
          if (c === '\x07' || n === 0x9c) this.state = 'text';
          else if (c === '\x1b') this.state = 'stringEscape';
          break;
        case 'stringEscape':
          this.state = c === '\\' ? 'text' : c === '\x1b' ? 'stringEscape' : 'string';
          break;
      }
    }
    return out.join('');
  }
}
