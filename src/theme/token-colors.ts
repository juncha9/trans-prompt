import * as vscode from 'vscode';
import { parseThemeDocument, selectTokenColors, type TokenColorRule } from './theme-file';

/**
 * 현재 VSCode 테마의 TextMate 토큰 색을 읽어 webview용 CSS 변수로 바꾼다.
 *
 * VSCode가 웹뷰에 주입하는 `--vscode-*`는 workbench 색(에디터 배경, 버튼 등)뿐이고
 * 문법 강조를 결정하는 `tokenColors`는 들어 있지 않다. 그래서 테마 파일을 직접 읽는다.
 * 어느 단계든 실패하면 빈 객체를 돌려주고, highlight.css가 `--vscode-charts-*`로 폴백한다.
 */

/** include 체인이 순환하거나 비정상적으로 길 때 멈추는 상한 */
const MAX_INCLUDE_DEPTH = 8;

/** 현재 테마 이름(label 또는 id)에 해당하는 테마 파일 경로. 내장 테마도 extensions.all에 있다 */
function findThemeUri(themeName: string): vscode.Uri | undefined {
	for (const extension of vscode.extensions.all) {
		const contributed = extension.packageJSON?.contributes?.themes;
		if (Array.isArray(contributed) == false) {
			continue;
		}
		for (const theme of contributed as { id?: string; label?: string; path?: string }[]) {
			if (theme.path == null) {
				continue;
			}
			if (theme.id !== themeName && theme.label !== themeName) {
				continue;
			}
			return vscode.Uri.joinPath(extension.extensionUri, theme.path);
		}
	}
	return undefined;
}

/**
 * 테마와 그 include 체인의 tokenColors를 한 배열로 편다.
 * include된 쪽이 앞(더 일반), 자기 규칙이 뒤(더 우선)에 오도록 쌓는다.
 */
async function loadRules(uri: vscode.Uri, depth: number): Promise<TokenColorRule[]> {
	if (depth > MAX_INCLUDE_DEPTH) {
		return [];
	}

	let raw: Uint8Array;
	try {
		raw = await vscode.workspace.fs.readFile(uri);
	}
	catch (error) {
		console.error('[trans-prompt] failed to read theme file:', uri.fsPath, error);
		return [];
	}

	const document = parseThemeDocument(new TextDecoder().decode(raw));
	if (document == null) {
		console.error('[trans-prompt] failed to parse theme file:', uri.fsPath);
		return [];
	}

	const rules: TokenColorRule[] = [];
	if (typeof document.include === 'string') {
		const includedUri = vscode.Uri.joinPath(uri, '..', document.include);
		rules.push(...await loadRules(includedUri, depth + 1));
	}
	if (Array.isArray(document.tokenColors) == true) {
		rules.push(...document.tokenColors);
	}
	return rules;
}

/**
 * 현재 테마에서 하이라이팅용 색을 뽑는다.
 *
 * @returns CSS 변수 이름(`--tp-hl-*`) → 색. 테마를 못 찾거나 규칙이 없으면 빈 객체.
 */
export async function readTokenColors(): Promise<Record<string, string>> {
	const themeName = vscode.workspace.getConfiguration('workbench').get<string>('colorTheme');
	if (themeName == null || themeName === '') {
		return {};
	}

	const themeUri = findThemeUri(themeName);
	if (themeUri == null) {
		return {};
	}

	const rules = await loadRules(themeUri, 0);
	if (rules.length === 0) {
		return {};
	}
	return selectTokenColors(rules);
}
