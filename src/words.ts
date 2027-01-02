/** The words an approval request has of its own, in the language of the user. What an agent reads stays in English. */
import type { Language } from './approval.js';

/**
 * In French, by their English, with the words of Twake Project itself: what has no French here does not compile.
 * `{}` is what they are about, a number or a name.
 */
const FRENCH = {
  // what is done
  'Create a board': 'Créer un tableau',
  'Rename a board': 'Renommer un tableau',
  'Change a board layout': 'Changer l’affichage d’un tableau',
  'Move a board': 'Déplacer un tableau',
  'Create a section': 'Créer une section',
  'Rename a section': 'Renommer une section',
  'Change the category of a section': 'Changer la catégorie d’une section',
  'Delete a section': 'Supprimer une section',
  'Create a task': 'Créer une tâche',
  'Create a subtask': 'Créer une sous-tâche',
  'Update a task': 'Modifier une tâche',
  'Move a task': 'Déplacer une tâche',
  'Complete a task': 'Terminer une tâche',
  'Cancel a task': 'Annuler une tâche',
  'Reopen a task': 'Rouvrir une tâche',
  'Assign a task': 'Assigner une tâche',
  'Write a task description': 'Écrire la description d’une tâche',
  'Comment a task': 'Commenter une tâche',
  'Create a label': 'Créer une étiquette',
  'Set the labels of a task': 'Choisir les étiquettes d’une tâche',
  'Archive a task': 'Archiver une tâche',
  'Restore a task': 'Restaurer une tâche',
  'Move a task to the trash': 'Mettre une tâche à la corbeille',
  'Add a reminder': 'Ajouter un rappel',
  'Remove a reminder': 'Supprimer un rappel',
  'Mark notifications as read': 'Marquer des notifications comme lues',
  'Move a task to another board': 'Déplacer une tâche vers un autre tableau',
  'Invite someone to a project': 'Inviter quelqu’un dans un projet',
  'Cancel an invitation': 'Annuler une invitation',
  'Change the role of a member': 'Changer le rôle d’un membre',
  'Remove a member from a project': 'Retirer un membre d’un projet',

  // the labels
  After: 'Après',
  As: 'En tant que',
  'Assigned to': 'Assignée à',
  Before: 'Avant',
  Board: 'Tableau',
  Category: 'Catégorie',
  Color: 'Couleur',
  Comment: 'Commentaire',
  Deadline: 'Date limite',
  Description: 'Description',
  'Due date': 'Échéance',
  'Due time': 'Heure d’échéance',
  Duration: 'Durée',
  'E-mail': 'E-mail',
  Effect: 'Effet',
  Effects: 'Effets',
  Invitation: 'Invitation',
  'Its tasks go to': 'Ses tâches vont dans',
  'Key prefix': 'Préfixe des tâches',
  Label: 'Étiquette',
  Labels: 'Étiquettes',
  Layout: 'Affichage',
  Member: 'Membre',
  Name: 'Nom',
  Notifications: 'Notifications',
  Now: 'Nouvel état',
  Priority: 'Priorité',
  Project: 'Projet',
  Reminder: 'Rappel',
  Repeats: 'Répétition',
  Role: 'Rôle',
  Section: 'Section',
  'Subtask of': 'Sous-tâche de',
  Task: 'Tâche',
  'Time zone': 'Fuseau horaire',
  Title: 'Titre',
  To: 'Vers',

  // what is said of a value
  'your account': 'votre compte',
  '{} (your account)': '{} (votre compte)',
  'your personal project': 'votre projet personnel',
  '{} board': '{} tableau',
  '{} boards': '{} tableaux',
  '{} task': '{} tâche',
  '{} tasks': '{} tâches',
  '{} characters': '{} caractères',
  none: 'aucune',
  nobody: 'personne',
  cleared: '(vide)',
  all: 'toutes',
  'one (id {})': 'une (id {})',
  'no section (they stay on the board)': 'aucune section (elles restent dans le tableau)',
  '{} min before the due time': '{} min avant l’échéance',
  'every day': 'chaque jour',
  'every week': 'chaque semaine',
  'every month': 'chaque mois',
  'every year': 'chaque année',
  'every {} days': 'tous les {} jours',
  'every {} weeks': 'toutes les {} semaines',
  'every {} months': 'tous les {} mois',
  'every {} years': 'tous les {} ans',
  'after completion': 'après l’achèvement',
  board: 'tableau',
  list: 'liste',
  calendar: 'calendrier',
  backlog: 'backlog',
  unstarted: 'à faire',
  started: 'en cours',
  completed: 'terminée',
  canceled: 'annulée',
  open: 'ouverte',
  viewer: 'lecteur',
  editor: 'éditeur',
  admin: 'administrateur',
  'assignees dropped: {}': 'responsables retirés : {}',
  'no assignee dropped': 'aucun responsable retiré',
  'labels created there: {}': 'étiquettes créées à l’arrivée : {}',
  'no label created': 'aucune étiquette créée',
  'other project ({}): people outside it lose their assignments, follows and reminders on the task':
    'autre projet ({}) : qui n’en est pas membre perd ses assignations, suivis et rappels sur la tâche',
  'the person gets access to every board of this project': 'accès à tout le projet',
  'the role applies to every board of this project': 'le rôle vaut pour tout le projet',
  'you leave this project: you lose access to every board, and your assignments, follows and reminders go':
    'vous quittez ce projet : vous perdez l’accès à tous ses tableaux, ainsi que vos assignations, suivis et rappels',
  'loses access to every board of the project, and their assignments, follows and reminders go':
    'perd l’accès à tous les tableaux du projet, ainsi que ses assignations, suivis et rappels',

  // the end of a request
  'Ref.': 'Réf.',
  'Accept to do it now, refuse to cancel.': 'Acceptez pour le faire maintenant, refusez pour annuler.',
} as const;

export type Words = keyof typeof FRENCH;

export const said = (words: Words, language: Language, about: string | number = ''): string =>
  (language === 'fr' ? FRENCH[words] : words).replace('{}', () => String(about));

/** "1 task", "3 tasks". None is singular in French. */
export const counted = (n: number, one: 'board' | 'task', language: Language): string =>
  said(n === 1 || (n === 0 && language === 'fr') ? `{} ${one}` : `{} ${one}s`, language, n);

const EACH = { days: 'every day', weeks: 'every week', months: 'every month', years: 'every year' } as const;

/** "every week", "every 2 weeks after completion". */
export const repeated = (every: number, unit: keyof typeof EACH, afterCompletion: boolean, language: Language): string =>
  [said(every === 1 ? EACH[unit] : `every {} ${unit}`, language, every), ...(afterCompletion ? [said('after completion', language)] : [])].join(' ');
