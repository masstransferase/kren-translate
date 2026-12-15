import { expect, it, vi } from 'vitest';
import { load } from 'cheerio';

vi.mock('vscode', () => ({ workspace: { getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }) }, env: {} }));

import { TUTOR_MAP, type TutorLesson } from '@kren/core/tutor';
import { createTutorViewState, tutorRecipeFromState } from '../src/tutor/state.js';
import { startTutorLessonGeneration } from '../src/resultsViewLesson.js';
import { renderKrenResultViewHtml } from '../src/resultViewHtml.js';
import { KrenResultsViewProvider } from '../src/resultsView.js';
import { PANEL_SETTINGS_FIXTURE } from './support/panelSettingsFixture.js';
import { mountedPanel } from './support/mountedPanel.js';

/**
 * I141 (owner 2026-12-15, VS Code 2.0.5 retest): with Neon on the Free Tier key, Draft failed and
 * the LESSON section showed only "Check your lesson settings, then draft the lesson."; the cause
 * was in the status region under the page heading, off screen. The cause now sits in the LESSON
 * section, beside Draft, in place of that instruction; a practice failure sits beside Practice.
 */
const TIER = 'gemini-4-neon is not available on the Free Tier key. Choose the Paid profile or another model.';
const INSTRUCTION = 'Check your lesson settings, then draft the lesson.';
const target = TUTOR_MAP.find(node => !TUTOR_MAP.some(child => child.parentId === node.id))!;

function view() {
  const state = createTutorViewState(); state.settings.routing.provider = 'gemini';
  state.selection = [{ nodeId: target.id, role: 'primary' }];
  return { showMissingCredentialError: KrenResultsViewProvider.prototype.showMissingCredentialError, tutorState: state, tutorGeneration: 0,
    tutorExampleControllers: new Map(), tutorReviewControllers: new Map(), tutorHintControllers: new Map(), render: vi.fn(),
    actions: { settings: () => PANEL_SETTINGS_FIXTURE, log: vi.fn(), notify: vi.fn(), generateTutor: vi.fn(async () => { throw new Error(TIER); }) } } as unknown as KrenResultsViewProvider;
}
const page = (state: KrenResultsViewProvider['tutorState']) => load(renderKrenResultViewHtml({ nonce: 'test', cspSource: '', settings: PANEL_SETTINGS_FIXTURE,
  proModels: [], tutor: state, activeScreen: 'tutor' }));

it('names the cause of a failed Draft in the LESSON section, beside Draft, in place of the instruction', async () => {
  const v = view();
  startTutorLessonGeneration(v);
  await vi.waitFor(() => expect(v.tutorState.lessonBusy).toBeFalsy());
  expect(v.tutorState.lessonFailure).toBe(TIER);
  const $ = page(v.tutorState);
  const lesson = $('.tutor-lesson-section');
  const status = lesson.children('[data-tutor-lesson-status]');
  expect(status.text()).toBe(TIER);
  expect(status.attr('role')).toBe('status');
  expect(status.attr('aria-live')).toBe('polite');
  // Directly before the row that holds Draft, and not repeated under the page heading.
  expect(status.next().find('[data-command="generateTutorLesson"]')).toHaveLength(1);
  expect($('[data-tutor-action-status]').text()).not.toContain(TIER);
  expect(lesson.text()).not.toContain(INSTRUCTION);
});

it('keeps the instruction, and no failure region, before any failure', () => {
  const $ = page(view().tutorState);
  expect($('.tutor-lesson-section').text()).toContain(INSTRUCTION);
  expect($('[data-tutor-lesson-status], [data-tutor-practice-status]')).toHaveLength(0);
});

// I141V finding: the live region and the failure sentence inside it both mention "KREN menu,
// Credentials", and the panel script added an Open Credentials link to each.
it('offers one Open Credentials link for a missing-key failure', () => {
  const state = view().tutorState;
  state.lessonFailure = 'Set your Gemini Free Tier API key in KREN menu, Credentials.';
  const html = renderKrenResultViewHtml({ nonce: 'test', cspSource: '', settings: PANEL_SETTINGS_FIXTURE, proModels: [], tutor: state, activeScreen: 'tutor' });
  const panel = mountedPanel(html, () => undefined);
  const links = panel.document.querySelectorAll('[data-tutor-lesson-status] [data-command="showCredentials"]');
  expect(links).toHaveLength(1);
  expect(links[0]!.closest('.tutor-failure')).toBeTruthy();
});

// I141V finding: with no lesson on screen (after Reset), a stored practice failure stays in LESSON, below the buttons.
it('keeps a practice failure in LESSON when no lesson is on screen', () => {
  const state = view().tutorState;
  state.exerciseFailure = TIER;
  const $ = page(state);
  const status = $('.tutor-lesson-section > [data-tutor-heading-actions] + [data-tutor-practice-status]');
  expect(status.text()).toBe(TIER);
  expect($('[data-tutor-practice-status]')).toHaveLength(1);
});

it('names a practice failure beside Practice', () => {
  const v = view();
  const state = v.tutorState;
  const recipe = tutorRecipeFromState(state);
  const lesson = { schemaVersion: 1, mapVersion: recipe.mapVersion, level: 'B2', lessonTitle: 'Pattern',
    primaryTarget: { ...target, nodeId: target.id, role: 'primary' }, supportingTargets: [], conceptExplanation: 'Concept.',
    patternStatement: 'Pattern.', interactionExplanation: 'Interaction.', rules: [], commonErrors: [], generationNotes: [],
    examples: [{ id: 'example-0', sentence: 'An example sentence.', targetIds: [target.id], annotations: [] }] } as unknown as TutorLesson;
  state.lesson = { recipe, lesson, findings: [] };
  state.exerciseFailure = TIER;
  const $ = page(state);
  const status = $('[data-tutor-lesson-practice-action] + [data-tutor-practice-status]');
  expect(status.text()).toBe(TIER);
  expect($('[data-tutor-action-status]').text()).not.toContain(TIER);
});
