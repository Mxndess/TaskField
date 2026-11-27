// Texto legível para cada tipo de atividade registrada.
const TEXTS = {
  'board.created': () => 'criou o quadro',
  'board.archived': () => 'arquivou o quadro',
  'board.restored': () => 'restaurou o quadro',
  'card.created': (d) => `criou a tarefa ${d}`,
  'card.renamed': (d) => `renomeou a tarefa para "${d}"`,
  'card.description': () => 'editou a descrição',
  'card.priority': (d) => `definiu a prioridade como ${d}`,
  'card.start_date': (d) => `alterou a data de início (${fmt(d)})`,
  'card.due_date': (d) => `alterou o prazo (${fmt(d)})`,
  'card.moved': (d) => `moveu para "${d}"`,
  'card.completed': () => 'concluiu a tarefa',
  'card.reopened': () => 'reabriu a tarefa',
  'card.assigned': (d) => `atribuiu a ${d}`,
  'card.unassigned': (d) => `removeu ${d} da tarefa`,
  'card.attachment': (d) => `anexou "${d}"`,
  'card.attachment_removed': (d) => `removeu o anexo "${d}"`,
  'card.deleted': (d) => `excluiu a tarefa "${d}"`,
  'card.trashed': (d) => `moveu a tarefa "${d}" para a lixeira`,
  'card.restored': (d) => `restaurou a tarefa "${d}" da lixeira`,
  'board.trashed': () => 'moveu o quadro para a lixeira',
  'board.restored_trash': () => 'restaurou o quadro da lixeira',
  'card.firmware_linked': (d) => `vinculou o firmware ${d}`,
  'card.firmware_unlinked': (d) => `desvinculou o firmware ${d}`,
};

function fmt(d) {
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d.split('-').reverse().join('/') : d;
}

export function activityText(a) {
  const f = TEXTS[a.action];
  return f ? f(a.detail || '') : a.action;
}
