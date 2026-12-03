import { TYPES } from './fabric.mjs';
import { projectWorkBoard } from './work-board.mjs';

const template = 'research-build-review';
const instructions = {
  research: 'Investigate the goal in the brief. Record the sources you checked, your recommendation, and the acceptance checks for implementation.',
  build: 'Read the research result and verify its evidence. Implement the brief within the declared paths. Report the changed branch, exact head, tests, and outstanding limitations.',
  review: 'Review the implementation at its reported revision against the original acceptance checks. Record what you inspected, what passed, and any remaining findings.',
};

export function startWorkflow(name) {
  if (name !== template) throw new Error('Unknown work-board workflow');
  return { template, stage: 'research', instructions: instructions.research };
}

export function createHandoff(board, { entryId }, actor, agent, space, retention) {
  const now = board.engine.clock();
  const projected = projectWorkBoard({ groupId:board.group, space, now, entryId,
    states:board.peer.states, claims:board.peer.claims });
  const previous = projected.items[0];
  if (!previous || previous.value.workflow?.template !== template) throw new Error('Choose a workflow item on this board');
  if (previous.status !== 'completed') throw new Error('The previous stage must be completed before handoff');
  if (previous.nextStageEntryId) return { entryId:previous.nextStageEntryId, existing:true };
  const stage = {research:'build', build:'review'}[previous.value.workflow.stage];
  if (!stage) throw new Error('Review is the final stage');
  const result = previous.results.find(row => row.value.status === 'completed');
  if (!result) throw new Error('The previous stage has no current completion evidence');
  const { title, brief, repository, allowedFiles, authority } = previous.value;
  const value = {
    title, brief, repository, allowedFiles, authority, base:result.value.head,
    createdBy:actor, createdAt:new Date(now).toISOString(),
    workflow:{template, stage, instructions:instructions[stage], rootEntryId:previous.value.workflow.rootEntryId ?? entryId,
      previousEntryId:entryId, previousResultEntryId:result.entryId},
  };
  return { entryId:board.peer.writeEntry(space, TYPES.request, value, 'owner', retention, agent), status:'available' };
}
