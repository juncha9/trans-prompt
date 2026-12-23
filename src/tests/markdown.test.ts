import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getParser, parseDocument, type SourceBlock } from '../markdown/parser';
import { escapeHtml, restoreSegment } from '../markdown/protect';
import { collectTranslatableTexts, renderBlocks } from '../markdown/render';

/** 기본은 원격 이미지 허용 — 이미지 렌더를 검증하는 케이스가 많고, 차단 경로는 따로 테스트한다 */
function parse(source: string, targetLanguage?: string): SourceBlock[] {
	return parseDocument(getParser(), source, { targetLanguage, loadRemoteImages: true });
}

/** 번역기가 아무것도 하지 않았다고 가정하고 그대로 되돌린다 */
function identityTranslations(blocks: readonly SourceBlock[]): Map<string, string> {
	const translations = new Map<string, string>();
	for (const text of collectTranslatableTexts(blocks)) {
		translations.set(text, text);
	}
	return translations;
}

function renderHtml(source: string): string {
	const blocks = parse(source);
	return renderBlocks(blocks, identityTranslations(blocks)).map(block => block.html).join('\n');
}

describe('front matter', () => {
	const SOURCE = [
		'---',
		'name: gitflux',
		'description: Git commit, branch, and PR conventions applied when writing messages',
		'allowed-tools: Bash, Read, Grep',
		'---',
		'',
		'# Title',
	].join('\n');

	it('키는 절대 번역 대상이 아니다', () => {
		const [frontMatter] = parse(SOURCE);
		assert.equal(frontMatter.kind, 'frontmatter');
		assert.deepEqual(frontMatter.frontMatterKeys, ['name', 'description', 'allowed-tools']);
	});

	it('식별자 값은 번역하지 않고 산문 값만 번역한다', () => {
		const [frontMatter] = parse(SOURCE);
		const translatable = frontMatter.segments.map(segment => segment.translatable);
		assert.deepEqual(translatable, [false, true, false], 'name/allowed-tools는 식별자라 번역 제외');
	});

	it('front matter 뒤의 헤딩 라인 번호가 밀리지 않는다', () => {
		const heading = parse(SOURCE).find(block => block.kind === 'heading');
		assert.equal(heading?.startLine, 6, 'front matter를 사전 스트립하면 여기가 어긋난다');
	});
});

describe('보호 대상', () => {
	it('코드펜스 본문은 번역 대상에 들어가지 않는다', () => {
		const blocks = parse('```bash\nnpm install --save-dev esbuild\n```\n');
		assert.deepEqual(collectTranslatableTexts(blocks), []);
		assert.equal(blocks[0].kind, 'code');
		assert.equal(blocks[0].lang, 'bash');
		assert.match(blocks[0].raw ?? '', /npm install/);
	});

	it('인라인 코드는 sentinel로 빠지고 자연어만 남는다', () => {
		const [block] = parse('- `feature`: Add new feature for the parser');
		const [segment] = block.segments;
		assert.equal(segment.guards.length, 1);
		assert.equal(segment.guards[0].reason, 'code');
		assert.equal(segment.masked.includes('feature`') , false);
		assert.match(segment.masked, /: Add new feature for the parser$/);
	});

	it('링크는 라벨만 번역하고 URL은 번역기에 넘기지 않는다', () => {
		const [block] = parse('See the [official guide](https://example.com/docs/a?b=1) for details');
		const [segment] = block.segments;
		assert.equal(segment.masked.includes('example.com'), false, 'href가 번역기 입력에 새면 안 된다');
		assert.match(segment.masked, /official guide/);
	});

	it('노출된 URL과 경로는 보호된다', () => {
		const [block] = parse('Read src/markdown/parser.ts and then visit https://example.com for the rest');
		const [segment] = block.segments;
		assert.equal(segment.masked.includes('parser.ts'), false);
		assert.equal(segment.masked.includes('https://'), false);
	});

	it('템플릿 변수는 보호된다', () => {
		const [block] = parse('Pass {{name}} and $ARGUMENTS into the template renderer now');
		const [segment] = block.segments;
		assert.equal(segment.masked.includes('{{name}}'), false);
		assert.equal(segment.masked.includes('$ARGUMENTS'), false);
	});

	it('자연어가 거의 없는 줄은 API를 타지 않는다', () => {
		const [block] = parse('- `--flag`: v1.2.3');
		assert.equal(block.segments[0].translatable, false);
	});
});

describe('이미 대상 언어인 줄', () => {
	it('한국어 문단은 target이 ko면 번역하지 않는다', () => {
		const [block] = parse('이 문서는 스킬의 동작 방식을 설명합니다.', 'ko');
		assert.equal(block.segments[0].translatable, false);
	});

	it('영문 기술 용어가 섞여 있어도 한국어 문장이면 건너뛴다', () => {
		const [block] = parse('Set `LOG_DIR` 환경변수를 지정하세요', 'ko');
		assert.equal(block.segments[0].translatable, false);
	});

	it('한글 단어 하나가 낀 영어 문장은 그대로 번역한다', () => {
		const [block] = parse('The --fast flag enables 빠른 모드', 'ko');
		assert.equal(block.segments[0].translatable, true);
	});

	it('같은 한국어라도 target이 ja면 번역 대상이다', () => {
		const [block] = parse('이 문서는 스킬의 동작 방식을 설명합니다.', 'ja');
		assert.equal(block.segments[0].translatable, true);
	});

	it('zh-CN처럼 지역 서브태그가 붙어도 스크립트를 찾는다', () => {
		const [block] = parse('这个文档说明技能的运行方式。', 'zh-CN');
		assert.equal(block.segments[0].translatable, false);
	});

	it('라틴 문자 대상 언어는 판정이 꺼져 기존대로 번역한다', () => {
		const [block] = parse('Cette phrase est deja en francais', 'fr');
		assert.equal(block.segments[0].translatable, true);
	});

	it('한국어 헤딩과 표 셀도 같은 판정을 받는다', () => {
		const heading = parse('## 사용 방법 안내', 'ko')[0];
		assert.equal(heading.segments[0].translatable, false);

		const table = parse([
			'| 이름 | 설명 |',
			'| --- | --- |',
			'| 실행 | 문서를 다시 렌더링합니다 |',
		].join('\n'), 'ko').find(block => block.kind === 'table');
		assert.deepEqual(table?.segments.map(segment => segment.translatable), [false, false, false, false]);
	});

	it('한국어 front matter 값은 산문이어도 건너뛴다', () => {
		const [frontMatter] = parse([
			'---',
			'description: 커밋 메시지를 작성할 때 적용하는 규칙 모음입니다',
			'---',
			'',
			'# Title',
		].join('\n'), 'ko');
		assert.equal(frontMatter.segments[0].translatable, false);
	});

	it('건너뛴 한국어 줄은 원문 그대로 렌더되고 pending이 아니다', () => {
		const blocks = parse('이 문단은 번역 없이 그대로 보여야 합니다.', 'ko');
		const [rendered] = renderBlocks(blocks, new Map());
		assert.equal(rendered.pending, false, 'pending이면 번역을 기다리는 것처럼 보인다');
		assert.match(rendered.html, /이 문단은 번역 없이 그대로 보여야 합니다./);
	});

	it('한국어 문서는 수집 단계에서 API 입력이 비어 있다', () => {
		const blocks = parse([
			'# 문서 제목',
			'',
			'이 문단은 이미 한국어로 작성되어 있습니다.',
			'',
			'- `--flag` 옵션을 사용하면 빠르게 실행됩니다',
		].join('\n'), 'ko');
		assert.deepEqual(collectTranslatableTexts(blocks), []);
	});
});

describe('이미지', () => {
	it('https 이미지는 img로 실린다', () => {
		const [block] = parse('![Usage](https://example.com/docs/usage.gif)');
		const html = renderBlocks(block ? [block] : [], new Map(), { awaitingTranslation: false })[0].html;
		assert.match(html, /<img class="tp-img-embed" src="https:\/\/example\.com\/docs\/usage\.gif" alt="Usage">/);
	});

	it('data:image URI도 실린다', () => {
		const [block] = parse('![dot](data:image/png;base64,iVBORw0KGgo=)');
		const html = renderBlocks([block], new Map(), { awaitingTranslation: false })[0].html;
		assert.match(html, /<img class="tp-img-embed" src="data:image\/png;base64,iVBORw0KGgo=" alt="dot">/);
	});

	it('스킴 대소문자를 가리지 않는다', () => {
		const [block] = parse('![dot](DATA:IMAGE/PNG;base64,iVBORw0KGgo=)');
		const html = renderBlocks([block], new Map(), { awaitingTranslation: false })[0].html;
		assert.match(html, /<img/, 'URI 스킴은 대소문자 구분이 없다');
	});

	it('load_remote_images가 꺼져 있으면 https 이미지를 싣지 않는다', () => {
		const blocks = parseDocument(getParser(), '![Usage](https://example.com/a.png)', { loadRemoteImages: false });
		const html = renderBlocks(blocks, new Map(), { awaitingTranslation: false })[0].html;
		assert.equal(html.includes('<img'), false, '문서를 여는 것만으로 외부 요청이 나가면 안 된다');
		assert.match(html, /<span class="tp-img">Usage<\/span>/);
	});

	it('꺼져 있어도 data: 이미지는 실린다 — 네트워크를 타지 않는다', () => {
		const blocks = parseDocument(getParser(), '![dot](data:image/png;base64,iVBORw0KGgo=)', { loadRemoteImages: false });
		const html = renderBlocks(blocks, new Map(), { awaitingTranslation: false })[0].html;
		assert.match(html, /<img/);
	});

	it('기본값은 차단 — 옵션을 안 주면 원격 이미지가 실리지 않는다', () => {
		const blocks = parseDocument(getParser(), '![Usage](https://example.com/a.png)');
		const html = renderBlocks(blocks, new Map(), { awaitingTranslation: false })[0].html;
		assert.equal(html.includes('<img'), false);
	});

	it('상대 경로는 CSP가 막으므로 alt로 남는다', () => {
		const [block] = parse('![Usage](./docs/imgs/usage.gif)');
		const html = renderBlocks([block], new Map(), { awaitingTranslation: false })[0].html;
		assert.equal(html.includes('<img'), false, '실을 수 없는 주소를 img로 내면 깨진 이미지가 뜬다');
		assert.match(html, /<span class="tp-img">Usage<\/span>/);
	});

	it('위험한 스킴은 img로 만들지 않는다', () => {
		for (const source of ['![x](javascript:alert(1))', '![x](vbscript:foo)', '![x](http://example.com/a.png)']) {
			const [block] = parse(source);
			const html = renderBlocks([block], new Map(), { awaitingTranslation: false })[0].html;
			assert.equal(html.includes('<img'), false, `${source} 는 실리면 안 된다`);
		}
	});

	it('data:text/html은 이미지가 아니므로 거른다', () => {
		const [block] = parse('![x](data:text/html;base64,PHNjcmlwdD4=)');
		const html = renderBlocks([block], new Map(), { awaitingTranslation: false })[0].html;
		assert.equal(html.includes('<img'), false);
	});

	it('alt와 src는 번역기에 넘어가지 않는다', () => {
		const [block] = parse('![A very long descriptive caption](https://example.com/a.png)');
		const [segment] = block.segments;
		assert.equal(segment.masked.includes('example.com'), false);
		assert.equal(segment.masked.includes('descriptive caption'), false);
	});

	it('번역기가 이미지를 삼켜도 문말에 되붙는다', () => {
		const [block] = parse('See ![Usage](https://example.com/a.png) for the full walkthrough');
		const [segment] = block.segments;
		const restored = restoreSegment('전체 과정은 여기를 보세요', segment);
		assert.match(restored.html, /tp-orphan/);
		assert.match(restored.html, /<img class="tp-img-embed"/);
	});
});

describe('복원', () => {
	it('sentinel 순서가 바뀌어도 조각을 되찾는다', () => {
		const [block] = parse('Run `npm install` before `npm test` to prepare the workspace');
		const [segment] = block.segments;
		// 한국어 번역은 어순이 뒤집힌다 — sentinel도 함께 이동한다
		const reordered = segment.masked.split('').reverse().join('');
		const restored = restoreSegment(reordered, segment);
		assert.equal(restored.missing.length, 0);
		assert.match(restored.html, /<code>npm install<\/code>/);
		assert.match(restored.html, /<code>npm test<\/code>/);
	});

	it('번역기가 삼킨 코드 조각은 문말에 되붙인다', () => {
		const [block] = parse('Run `npm install` to set up the project workspace');
		const [segment] = block.segments;
		const restored = restoreSegment('프로젝트 작업공간을 준비합니다', segment);
		assert.equal(restored.missing.length, 1);
		assert.match(restored.html, /tp-orphan/);
		assert.match(restored.html, /<code>npm install<\/code>/);
	});

	it('짝이 맞지 않는 강조 태그는 버려 HTML이 깨지지 않게 한다', () => {
		const [block] = parse('This is **very important** to remember');
		const [segment] = block.segments;
		// 여는 태그 sentinel만 살아남고 닫는 쪽이 사라진 상황
		const closeSentinel = String.fromCharCode(0xE000 + 1);
		const openOnly = segment.masked.split(closeSentinel).join('');
		///[-]$/u, '');
		const restored = restoreSegment(openOnly, segment);
		const openCount = (restored.html.match(/<strong>/g) ?? []).length;
		const closeCount = (restored.html.match(/<\/strong>/g) ?? []).length;
		assert.equal(openCount, closeCount, '열고 닫는 개수가 맞아야 한다');
	});

	it('번역문에 섞여 들어온 마크업은 태그가 되지 않는다', () => {
		const [block] = parse('Plain sentence that will be translated somehow');
		const [segment] = block.segments;
		const restored = restoreSegment('<img src=x onerror=alert(1)>', segment);
		assert.equal(restored.html.includes('<img'), false);
		assert.match(restored.html, /&lt;img/);
	});
});

describe('렌더', () => {
	it('헤딩 레벨이 유지된다', () => {
		assert.match(renderHtml('### Deep heading here'), /<h3>/);
	});

	it('표는 th/td와 정렬 클래스로 렌더된다', () => {
		const html = renderHtml([
			'| Name | Value |',
			'| --- | ---: |',
			'| alpha | one hundred |',
		].join('\n'));
		assert.match(html, /<table>/);
		assert.match(html, /<th[^>]*>Name<\/th>/);
		// markdown-it은 정렬을 style= 속성으로 내는데 CSP가 막으므로 클래스여야 한다
		assert.match(html, /class="ta-right"/);
		assert.equal(html.includes('style='), false, 'style= 속성은 CSP에 막힌다');
	});

	it('task list 체크 상태를 읽는다', () => {
		const blocks = parse('- [x] done item here\n- [ ] pending item here');
		assert.equal(blocks[0].checked, true);
		assert.equal(blocks[1].checked, false);
		assert.equal(blocks[0].segments[0].masked.startsWith('[x]'), false, '마커는 번역문에서 빠져야 한다');
	});

	it('raw HTML은 실행되지 않고 리터럴로 보인다', () => {
		const html = renderHtml('Some text <script>alert(1)</script> more text here');
		assert.equal(html.includes('<script>'), false);
		assert.match(html, /&lt;script&gt;/);
	});

	it('중첩 리스트 깊이를 기록한다', () => {
		const blocks = parse('- outer item text\n    - inner item text');
		const items = blocks.filter(block => block.kind === 'list_item');
		assert.equal(items[0].depth, 0);
		assert.equal(items[1].depth, 1);
	});

	it('인용문 깊이를 기록한다', () => {
		const blocks = parse('> quoted sentence goes here');
		assert.equal(blocks[0].quote, 1);
	});

	it('블록 id는 다른 곳을 편집해도 유지된다', () => {
		const before = parse('# Title here\n\nStable paragraph text.\n');
		const after = parse('# Title here\n\nNew inserted paragraph.\n\nStable paragraph text.\n');
		const stableBefore = before.find(block => block.segments[0]?.masked === 'Stable paragraph text.');
		const stableAfter = after.find(block => block.segments[0]?.masked === 'Stable paragraph text.');
		assert.equal(stableBefore?.id, stableAfter?.id, 'id가 바뀌면 DOM 패칭이 매번 전체 교체가 된다');
	});

	it('번역이 없는 블록은 원문을 보여주고 pending으로 표시된다', () => {
		const blocks = parse('A sentence that has not been translated yet.');
		const [rendered] = renderBlocks(blocks, new Map());
		assert.equal(rendered.pending, true);
		assert.match(rendered.html, /has not been translated yet/);
	});
});

describe('번역 없이 읽기 (API 키 없음)', () => {
	const SOURCE = [
		'---',
		'description: A reader panel that renders markdown with translation',
		'---',
		'',
		'# Getting started',
		'',
		'Run `npm install` before starting the development server.',
		'',
		'| Name | Value |',
		'| --- | --- |',
		'| alpha | one hundred |',
	].join('\n');

	it('번역이 하나도 없어도 원문이 그대로 렌더된다', () => {
		const blocks = parse(SOURCE, 'ko');
		const html = renderBlocks(blocks, new Map(), { awaitingTranslation: false })
			.map(block => block.html)
			.join('\n');
		assert.match(html, /<h1>Getting started<\/h1>/);
		assert.match(html, /<code>npm install<\/code>/);
		assert.match(html, /<th[^>]*>Name<\/th>/);
		assert.match(html, /renders markdown with translation/, 'front matter 값도 원문으로 남아야 한다');
	});

	it('awaitingTranslation=false면 pending이 남지 않는다', () => {
		const blocks = parse(SOURCE, 'ko');
		const rendered = renderBlocks(blocks, new Map(), { awaitingTranslation: false });
		assert.equal(rendered.some(block => block.pending === true), false, 'pending이 남으면 영원히 기다리는 표시가 된다');
	});

	it('기본값은 pending을 남긴다 — 키가 있을 때의 스트리밍 경로', () => {
		const blocks = parse(SOURCE, 'ko');
		const rendered = renderBlocks(blocks, new Map());
		assert.equal(rendered.some(block => block.pending === true), true);
	});

	it('pending 차이는 블록 hash에 반영된다', () => {
		const blocks = parse(SOURCE, 'ko');
		const awaiting = renderBlocks(blocks, new Map());
		const settled = renderBlocks(blocks, new Map(), { awaitingTranslation: false });
		const changed = awaiting.filter((block, index) => block.hash !== settled[index].hash);
		assert.equal(changed.length > 0, true, 'hash가 같으면 패치가 스킵돼 pending 표시가 안 걷힌다');
	});
});

describe('커서 위치 → 블록 조회', () => {
	it('라인 번호로 블록을 찾는다 (reloadAtCursor의 기반)', () => {
		const blocks = parse('# Title here\n\nFirst paragraph here.\n\nSecond paragraph here.\n');
		const atLine4 = blocks.find(block => 4 >= block.startLine && 4 < block.endLine);
		assert.equal(atLine4?.segments[0].masked, 'Second paragraph here.');
	});

	it('빈 줄에는 대응하는 블록이 없다', () => {
		const blocks = parse('# Title here\n\nParagraph here.\n');
		const atBlankLine = blocks.find(block => 1 >= block.startLine && 1 < block.endLine);
		assert.equal(atBlankLine, undefined);
	});

	it('캐시 키는 소스 라인이 아니라 마스킹된 세그먼트다', () => {
		const source = '- `feature`: Add new feature';
		const [block] = parse(source);
		// 1.5.1처럼 에디터 라인 텍스트로 캐시를 지우면 어떤 키와도 맞지 않아 조용히 실패한다
		assert.notEqual(block.segments[0].masked, source.trim());
	});
});

describe('escapeHtml', () => {
	it('HTML 특수문자를 모두 이스케이프한다', () => {
		assert.equal(escapeHtml(`<a href="x">&'`), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
	});
});
