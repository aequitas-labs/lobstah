export interface ChecklistItem {
  id: string;
  text: string;
  checked: boolean;
}

export interface ChecklistProgress {
  items: ChecklistItem[];
  readOnly: boolean;
}

