import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseThemeDocument, pickColor, selectTokenColors, stripJsonComments, type TokenColorRule } from '../theme/theme-file';

/** VSCode 기본 Dark+ 계열에서 실제로 쓰이는 형태를 줄여 옮긴 것 */
const DARK_RULES: TokenColorRule[] = [
	{ scope: 'comment', settings: { foreground: '#6A9955' } },
	{ scope: ['keyword.control', 'keyword.operator.expression'], settings: { foreground: '#C586C0' } },
	{ scope: 'keyword', settings: { foreground: '#569CD6' } },
	{ scope: 'string', settings: { foreground: '#CE9178' } },
	{ scope: 'constant.numeric', settings: { foreground: '#B5CEA8' } },
	{ scope: 'entity.name.function', settings: { foreground: '#DCDCAA' } },
	{ scope: 'entity.name.type', settings: { foreground: '#4EC9B0' } },
	{ scope: 'variable', settings: { foreground: '#9CDCFE' } },
	{ scope: 'entity.other.attribute-name', settings: { foreground: '#9CDCFE' } },
	{ scope: 'entity.name.tag', settings: { foreground: '#569CD6' } },
	{ scope: 'markup.deleted', settings: { foreground: '#CE9178' } },
	{ scope: 'markup.inserted', settings: { foreground: '#B5CEA8' } },
];

describe('테마 파일 파싱', () => {
	it('줄 주석과 블록 주석을 걷어낸다', () => {
		const source = [
			'{',
			'  // 줄 주석',
			'  /* 블록',
			'     주석 */',
			'  "include": "./dark_vs.json"',
			'}',
		].join('\n');
		assert.deepEqual(parseThemeDocument(source), { include: './dark_vs.json' });
	});

	it('문자열 안의 //와 /*는 지우지 않는다', () => {
		const source = '{ "url": "https://example.com/a", "glob": "/*.ts" }';
		const parsed = parseThemeDocument(source) as unknown as { url: string; glob: string };
		assert.equal(parsed.url, 'https://example.com/a', 'URL의 //를 주석으로 보면 파일이 통째로 깨진다');
		assert.equal(parsed.glob, '/*.ts');
	});

	it('이스케이프된 따옴표가 문자열을 끝내지 않는다', () => {
		const parsed = parseThemeDocument('{ "quoted": "a \\" // b" }') as unknown as { quoted: string };
		assert.equal(parsed.quoted, 'a " // b');
	});

	it('트레일링 콤마를 허용한다', () => {
		const parsed = parseThemeDocument('{ "tokenColors": [ { "scope": "comment" }, ], }');
		assert.equal(parsed?.tokenColors?.length, 1);
	});

	it('깨진 JSON은 null이다 — 폴백 경로로 떨어뜨린다', () => {
		assert.equal(parseThemeDocument('{ not json'), null);
	});

	it('주석 제거가 줄 수를 바꾸지 않는다', () => {
		const stripped = stripJsonComments('{\n// a\n"b": 1\n}');
		assert.equal(stripped.split('\n').length, 4);
	});
});

describe('scope → 색 선택', () => {
	it('정확히 일치하는 scope를 우선한다', () => {
		assert.equal(pickColor(DARK_RULES, 'keyword'), '#569CD6');
		assert.equal(pickColor(DARK_RULES, 'keyword.control'), '#C586C0', '배열 안의 구체 scope가 이겨야 한다');
	});

	it('접두사 매칭으로 하위 scope를 덮는다', () => {
		assert.equal(pickColor(DARK_RULES, 'comment.line.double-slash'), '#6A9955');
	});

	it('매칭이 없으면 undefined', () => {
		assert.equal(pickColor(DARK_RULES, 'meta.nonexistent'), undefined);
	});

	it('`source.ts keyword`처럼 중첩된 셀렉터는 마지막 조각으로 본다', () => {
		const rules: TokenColorRule[] = [{ scope: 'source.ts keyword', settings: { foreground: '#ABCDEF' } }];
		assert.equal(pickColor(rules, 'keyword'), '#ABCDEF');
	});

	it('hex가 아닌 값은 무시한다 — CSS로 그대로 흘리지 않는다', () => {
		const rules: TokenColorRule[] = [
			{ scope: 'keyword', settings: { foreground: 'red; background: url(x)' } },
			{ scope: 'keyword', settings: { foreground: '#112233' } },
		];
		assert.equal(pickColor(rules, 'keyword'), '#112233');
	});

	it('foreground가 없는 규칙(fontStyle만)은 건너뛴다', () => {
		const rules: TokenColorRule[] = [
			{ scope: 'keyword', settings: { fontStyle: 'bold' } },
			{ scope: 'keyword', settings: { foreground: '#445566' } },
		];
		assert.equal(pickColor(rules, 'keyword'), '#445566');
	});
});

describe('CSS 변수 맵 생성', () => {
	it('주요 그룹이 모두 채워진다', () => {
		const colors = selectTokenColors(DARK_RULES);
		assert.equal(colors['--tp-hl-comment'], '#6A9955');
		assert.equal(colors['--tp-hl-keyword'], '#C586C0', 'keyword.control이 첫 후보다');
		assert.equal(colors['--tp-hl-string'], '#CE9178');
		assert.equal(colors['--tp-hl-number'], '#B5CEA8');
		assert.equal(colors['--tp-hl-function'], '#DCDCAA');
		assert.equal(colors['--tp-hl-type'], '#4EC9B0');
		assert.equal(colors['--tp-hl-tag'], '#569CD6');
	});

	it('규칙이 비면 빈 맵 — 호출부가 폴백으로 떨어진다', () => {
		assert.deepEqual(selectTokenColors([]), {});
	});

	it('테마에 없는 그룹은 키 자체를 만들지 않는다', () => {
		const colors = selectTokenColors([{ scope: 'comment', settings: { foreground: '#111111' } }]);
		assert.deepEqual(Object.keys(colors), ['--tp-hl-comment']);
	});

	it('include된 기반 규칙보다 뒤에 쌓인 자기 규칙이 이긴다', () => {
		const merged: TokenColorRule[] = [
			{ scope: 'string', settings: { foreground: '#000001' } },
			{ scope: 'string', settings: { foreground: '#000002' } },
		];
		assert.equal(selectTokenColors(merged)['--tp-hl-string'], '#000002');
	});
});
