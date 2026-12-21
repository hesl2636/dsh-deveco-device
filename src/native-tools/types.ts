export interface ErrorItem {
  code: string;
  message: string;
  field?: string;
}

export interface NextAction {
  cmd: string;
  when: string;
}
