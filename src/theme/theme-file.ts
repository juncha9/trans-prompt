/**
 * VSCode 테마 파일(JSON with comments)을 읽어 하이라이팅 색을 고르는 순수 계층.
 *
 * 이 파일은 `vscode`를 import하지 않는다 — 파일을 어디서 어떻게 읽어오는지는 호출부의 몫이고,
 * 여기는 문자열이 들어오면 색 맵이 나오는 변환만 담당한다 (그래야 Electron 없이 테스트된다).
 */

/** 우리가 주입하는 변수 이름 → 그 색을 찾을 TextMate scope 후보 (앞에서부터 먼저 맞는 것) */
const TOKEN_GROUPS: readonly { variable: string; scopes: readonly string[] }[] = [
	{ variable: 'comment', scopes: ['comment', 'comment.line', 'punctuation.definition.comment'] },
	{ variable: 'keyword', scopes: ['keyword.control', 'keyword', 'storage.type', 'storage'] },
	{ variable: 'string', scopes: ['string.quoted', 'string', 'string.template'] },
	{ variable: 'number', scopes: ['constant.numeric', 'constant.language', 'constant'] },
	{ variable: 'function', scopes: ['entity.name.function', 'support.function', 'meta.function-call'] },
	{ variable: 'type', scopes: ['entity.name.type', 'support.type', 'support.class', 'entity.name.class'] },
	{ variable: 'variable', scopes: ['variable', 'variable.other.readwrite', 'meta.definition.variable.name'] },
	{ variable: 'attr', scopes: ['entity.other.attribute-name', 'support.type.property-name', 'variable.other.property'] },
	{ variable: 'tag', scopes: ['entity.name.tag'] },
	{ variable: 'meta', scopes: ['meta.preprocessor', 'keyword.other.unit'] },
	{ variable: 'deleted', scopes: ['markup.deleted'] },
	{ variable: 'inserted', scopes: ['markup.inserted'] },
	{ variable: 'section', scopes: ['markup.heading', 'entity.name.section'] },
];

export interface TokenColorRule {
	scope?: string | string[];
	settings?: { foreground?: string; fontStyle?: string };
}

export interface ThemeDocument {
	include?: string;
	tokenColors?: TokenColorRule[];
}

/** 테마 파일에서 온 값을 CSS로 흘리기 전에 통과시키는 형태 검사 */
const HEX_COLOR = /^#[0-9a-fA-F]{3,8}$/;

/**
 * JSON with comments를 평범한 JSON으로 만든다.
 *
 * VSCode 내장 테마(dark_plus.json 등)는 주석과 트레일링 콤마를 쓴다.
 * 문자열 리터럴 안의 `//`나 `/*`를 지우면 안 되므로 따옴표 상태를 추적하며 훑는다.
 */
export function stripJsonComments(source: string): string {
	const output: string[] = [];
	let inString = false;
	let inLineComment = false;
	let inBlockComment = false;

	for (let index = 0; index < source.length; index++) {
		const char = source[index];
		const next = source[index + 1];

		if (inLineComment == true) {
			if (char === '\n') {
				inLineComment = false;
				output.push(char);
			}
			continue;
		}
		if (inBlockComment == true) {
			if (char === '*' && next === '/') {
				inBlockComment = false;
				index += 1;
				continue;
			}
			// 개행은 남긴다 — 지우면 JSON.parse 에러의 줄 번호가 원본과 어긋나 진단이 어려워진다
			if (char === '\n') {
				output.push(char);
			}
			continue;
		}
		if (inString == true) {
			output.push(char);
			// 이스케이프된 문자는 통째로 넘긴다 — `\"`를 문자열 종료로 오독하지 않기 위해
			if (char === '\\') {
				output.push(source[index + 1] ?? '');
				index += 1;
				continue;
			}
			if (char === '"') {
				inString = false;
			}
			continue;
		}

		if (char === '"') {
			inString = true;
			output.push(char);
			continue;
		}
		if (char === '/' && next === '/') {
			inLineComment = true;
			index += 1;
			continue;
		}
		if (char === '/' && next === '*') {
			inBlockComment = true;
			index += 1;
			continue;
		}
		output.push(char);
	}

	// `,]` / `,}` 형태의 트레일링 콤마 제거
	return output.join('').replace(/,(\s*[}\]])/g, '$1');
}

/** 테마 문서를 읽는다. 주석/트레일링 콤마를 허용하고, 깨져 있으면 null */
export function parseThemeDocument(source: string): ThemeDocument | null {
	try {
		return JSON.parse(stripJsonComments(source)) as ThemeDocument;
	}
	catch {
		return null;
	}
}

/** 규칙 하나가 커버하는 scope 목록. 문자열 형태는 쉼표로 여러 개를 담을 수 있다 */
function toScopeList(scope: string | string[] | undefined): string[] {
	if (scope == null) {
		return [];
	}
	if (Array.isArray(scope) == true) {
		return scope;
	}
	return scope.split(',').map(entry => entry.trim()).filter(entry => entry !== '');
}

/**
 * 요청한 scope에 가장 잘 맞는 색을 고른다.
 *
 * TextMate는 "더 구체적인 셀렉터가 이긴다"를 따르므로 정확히 일치 > 접두사 일치 순으로 보고,
 * 접두사끼리는 더 긴 쪽을 택한다. 구체성이 같으면 뒤에 선언된 규칙이 이긴다 —
 * include된 기반 테마보다 자기 규칙이 뒤에 쌓이므로 자연히 자기 것이 우선한다.
 */
export function pickColor(rules: readonly TokenColorRule[], scope: string): string | undefined {
	let best: { color: string; specificity: number } | undefined;

	for (const rule of rules) {
		const foreground = rule.settings?.foreground;
		if (foreground == null || HEX_COLOR.test(foreground) == false) {
			continue;
		}
		for (const candidate of toScopeList(rule.scope)) {
			// `source.ts keyword` 같은 하위 셀렉터는 마지막 조각이 실제 대상이다
			const leaf = candidate.split(/\s+/).pop() ?? candidate;
			let specificity = -1;
			if (leaf === scope) {
				specificity = 1000;
			}
			else if (scope.startsWith(`${leaf}.`) == true) {
				specificity = leaf.length;
			}
			if (specificity < 0) {
				continue;
			}
			if (best == null || specificity >= best.specificity) {
				best = { color: foreground, specificity };
			}
		}
	}

	return best?.color;
}

/**
 * tokenColors 규칙 배열에서 하이라이팅용 CSS 변수 맵을 만든다.
 *
 * @returns `--tp-hl-*` → 색. 매칭되는 scope가 하나도 없으면 빈 객체.
 */
export function selectTokenColors(rules: readonly TokenColorRule[]): Record<string, string> {
	const colors: Record<string, string> = {};
	for (const group of TOKEN_GROUPS) {
		for (const scope of group.scopes) {
			const color = pickColor(rules, scope);
			if (color == null) {
				continue;
			}
			colors[`--tp-hl-${group.variable}`] = color;
			break;
		}
	}
	return colors;
}
