let teacherSessionPassword = "";

export const teacherSessionService = {
  remember(password: string) {
    teacherSessionPassword = password;
  },

  getPassword(): string {
    return teacherSessionPassword;
  },

  /** Every admin function checks the teacher password again on the server. */
  getHeaders(): Record<string, string> {
    return { "x-admin-password": teacherSessionPassword };
  },

  clear() {
    teacherSessionPassword = "";
  }
};
