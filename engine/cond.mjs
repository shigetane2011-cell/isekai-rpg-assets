// フラグの条件（all / any / not / flag・eq）の読み取り。出口・出来事・結末・同行の条件で共通。
export function evalCond(c, flags) {
  if (!c) return true;
  if (c.all) return c.all.every((x) => evalCond(x, flags));
  if (c.any) return c.any.some((x) => evalCond(x, flags));
  if (c.not) return !evalCond(c.not, flags);
  if (c.flag) return (flags[c.flag] ?? false) === (c.eq ?? true);
  return true;
}
