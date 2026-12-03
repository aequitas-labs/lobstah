import { describe, expect, it } from 'vitest';
import { exclusionFor, extraneousComments, findExtraneousComments, stripExtraneousComments } from '../scripts/comments.mjs';

const found = (file: string, source: string): string[] => extraneousComments(file, source).map((comment: { text: string }) => comment.text);
const stripped = (file: string, source: string): string => stripExtraneousComments(file, source).text;

describe('finding comments in TypeScript and JavaScript', () => {
  it('finds line, block and doc comments', () => {
    expect(found('a.ts', '// line\nconst a = 1; /* block */\n/** doc */\nexport function b() {}\n')).toEqual([
      '// line',
      '/* block */',
      '/** doc */',
    ]);
  });

  it('leaves comment-like text in strings, templates, regular expressions and JSX alone', () => {
    const source = [
      "const url = 'https://example.com/a';",
      'const glob = "/* not a comment */";',
      'const template = `// ${url} /* still text */`;',
      'const pattern = /\\/\\/+/g;',
      'const view = <p>// shown to the homeowner</p>;',
      '',
    ].join('\n');
    expect(found('a.tsx', source)).toEqual([]);
  });

  it('keeps lint, type-checker, coverage and test directives, TODOs and references', () => {
    const source = [
      '/// <reference types="node" />',
      `// @${'vitest'}-environment node`,
      '// eslint-disable-next-line no-console',
      '// @ts-expect-error untyped module',
      '// biome-ignore lint: reason',
      '// prettier-ignore',
      '/* c8 ignore next */',
      '/* v8 ignore start */',
      '// TODO(BAS-123): split the booking flow',
      'const value = /* @__PURE__ */ make();',
      '',
    ].join('\n');
    expect(found('a.ts', source)).toEqual([]);
  });

  it('keeps a license header but not the same words later in the file', () => {
    const source =
      '/* Copyright 2026 Example. Licensed under MIT. */\nconst a = 1;\n// copyright of the receipt belongs to the contractor\n';
    expect(found('a.ts', source)).toEqual(['// copyright of the receipt belongs to the contractor']);
  });

  it('refuses a file it cannot parse, unless the file has no comment to remove', () => {
    expect(() => found('a.ts', 'const = ; // explains')).toThrow(/cannot parse/);
    expect(found('a.ts', 'const = ;')).toEqual([]);
  });
});

describe('finding comments in other languages', () => {
  it('reads Swift strings, raw strings, interpolation and nested block comments', () => {
    const source = [
      'let url = "https://example.com" // trailing',
      'let raw = #"a "// quoted" b"#',
      'let mixed = "\\(name("//")) done"',
      '/* outer /* inner */ still outer */',
      'let multiline = """',
      '  // inside a string',
      '  """',
      '// swiftlint:disable line_length',
      '// swift-tools-version:5.9',
      '',
    ].join('\n');
    expect(found('Package.swift', source)).toEqual(['// trailing', '/* outer /* inner */ still outer */']);
    expect(found('Sources/a.swift', '// swift-tools-version:5.9\n')).toEqual(['// swift-tools-version:5.9']);
  });

  it('reads shell quoting, parameter expansion and heredocs', () => {
    const source = [
      '#!/bin/sh',
      '# explains the launcher',
      'count=$# # how many arguments',
      'length=${#name}',
      'echo \'not # a comment\' "nor # this" url#fragment',
      'cat <<EOF',
      '# heredoc text',
      'EOF',
      '# shellcheck disable=SC2086',
      '',
    ].join('\n');
    expect(found('a.sh', source)).toEqual(['# explains the launcher', '# how many arguments']);
  });

  it('reads Python strings and keeps encoding declarations', () => {
    const source = '# -*- coding: utf-8 -*-\nname = "a # b"\ntext = """\n# inside\n"""\nx = 1  # trailing\n';
    expect(found('a.py', source)).toEqual(['# trailing']);
  });

  it('reads YAML scalars and the shell inside a workflow run block', () => {
    const source = [
      '# workflow comment',
      'name: "CI # not a comment"',
      "title: it's fine # trailing",
      'link: https://example.com/#anchor',
      'steps:',
      '  - run: |',
      '      # shell comment',
      '      echo "#done"',
      '    with:',
      '      notes: |',
      '        # text in a block scalar',
      '',
    ].join('\n');
    expect(found('a.yml', source)).toEqual(['# workflow comment', '# trailing', '# shell comment']);
  });

  it('reads CSS, JSON with comments, SQL and TOML', () => {
    expect(found('a.css', 'a { background: url(https://example.com/a.png); content: "/* text */"; } /* note */\n')).toEqual(['/* note */']);
    expect(found('a.jsonc', '{ "url": "https://example.com", // note\n "b": 1 }\n')).toEqual(['// note']);
    expect(found('a.sql', "SELECT '-- text' -- note\n;\n")).toEqual(['-- note']);
    expect(found('a.toml', 'name = "a # b" # note\n')).toEqual(['# note']);
  });

  it('reads HTML comments and the scripts and styles inside the page, keeping site build directives', () => {
    const source = [
      '<!-- head:meta -->',
      '<!-- explains the page -->',
      '<span><!-- icon github --></span>',
      '<!-- include handoff.html id=hero -->',
      '<script>',
      '  // explains the script',
      "  const a = '<!-- text -->';",
      '</script>',
      '<style>/* explains the style */</style>',
      '',
    ].join('\n');
    expect(found('a.html', source)).toEqual(['<!-- explains the page -->', '// explains the script', '/* explains the style */']);
  });

  it('reads a file with no extension by its shebang', () => {
    expect(found('bin/tool', '#!/bin/sh\n# explains\nexec node main.js\n')).toEqual(['# explains']);
    expect(found('bin/tool', '#!/usr/bin/env node\n// explains\n')).toEqual(['// explains']);
  });
});

describe('stripping comments', () => {
  it('removes whole comment lines and the blank line they leave', () => {
    expect(stripped('a.ts', '// header\n\nimport a from "a";\n\n// explains b\n\nconst b = a;\n')).toBe(
      'import a from "a";\n\nconst b = a;\n',
    );
  });

  it('removes trailing and leading comments but keeps the code', () => {
    expect(stripped('a.ts', 'const a = 1; // trailing\n  /* leading */ const b = 2;\n')).toBe('const a = 1;\n  const b = 2;\n');
  });

  it('removes an inline comment without joining the words around it', () => {
    expect(stripped('a.ts', 'call(/* first */ a, b);\nreturn/**/value;\n')).toBe('call(a, b);\nreturn value;\n');
  });

  it('keeps a newline where a multi-line comment separated a return from its value', () => {
    expect(stripped('a.ts', 'function f() { return /* one\n two */ 1; }\n')).toBe('function f() { return \n 1; }\n');
  });

  it('drops a blank line left at the top of a block or before its end', () => {
    expect(stripped('a.ts', 'function f() {\n  // explains\n\n  return 1;\n\n  // dangling\n}\n')).toBe('function f() {\n  return 1;\n}\n');
  });

  it('keeps CRLF line endings', () => {
    expect(stripped('a.ts', 'const a = 1; // note\r\n// whole line\r\nconst b = 2;\r\n')).toBe('const a = 1;\r\nconst b = 2;\r\n');
  });

  it('keeps allowed comments while removing the rest', () => {
    expect(stripped('a.ts', '// explains\n// TODO(BAS-1): handle refunds\nconst receipt = 1;\n')).toBe(
      '// TODO(BAS-1): handle refunds\nconst receipt = 1;\n',
    );
  });
});

describe('the repository', () => {
  it('excludes generated, vendored and migration files', () => {
    expect(exclusionFor('pnpm-lock.yaml')?.reason).toMatch(/generated/);
    expect(exclusionFor('services/wharf/migrations/0001_auth.sql')?.reason).toMatch(/migrations/);
    expect(exclusionFor('patches/vitest@3.2.7.patch')?.reason).toMatch(/vendored/);
    expect(exclusionFor('packages/core/src/index.ts')).toBeUndefined();
  });

  it('has no extraneous comments', { timeout: 60_000 }, () => {
    expect(findExtraneousComments()).toEqual([]);
  });
});
