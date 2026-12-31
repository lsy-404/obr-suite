export type Value = number | string | boolean | null | undefined | Value[] | { [key: string]: Value };
export type Scope = Record<string, Value>;
type Node = (scope: Scope) => Value;

const TOKEN = /\s*(\d+(?:\.\d+)?|'[^']*'|"[^"]*"|[\p{L}_][\p{L}\p{N}_]*|&&|\|\||==|!=|<=|>=|[-+*/%<>!().,])/uy;

const num = (v: Value) => typeof v === 'number' ? v : typeof v === 'boolean' ? Number(v) : 0;
const field = (v: Value, key: string): Value =>
  v && typeof v === 'object' && !Array.isArray(v) && Object.prototype.hasOwnProperty.call(v, key) ? v[key] : undefined;

const functions: Record<string, (args: Value[]) => Value> = {
  has: ([who, id]) => { const list = field(who, 'statuses'); return Array.isArray(list) && list.includes(id!); },
  min: args => Math.min(...args.map(num)),
  max: args => Math.max(...args.map(num)),
  floor: ([n]) => Math.floor(num(n)),
  ceil: ([n]) => Math.ceil(num(n)),
};

function compile(source: string): Node {
  if (source.length > 300) throw new Error('表达式过长');
  const tokens: string[] = [];
  TOKEN.lastIndex = 0;
  const text = source.trimEnd();
  while (TOKEN.lastIndex < text.length) {
    const at = TOKEN.lastIndex;
    const m = TOKEN.exec(text);
    if (!m) throw new Error(`表达式第 ${at + 1} 个字符无法识别`);
    tokens.push(m[1]!);
  }
  let i = 0, depth = 0;
  const eat = (t: string) => tokens[i] === t && (i++, true);
  const need = (t: string) => { if (!eat(t)) throw new Error(`表达式缺少「${t}」`); };

  const atom = (): Node => {
    if (++depth > 40) throw new Error('表达式嵌套过深');
    const t = tokens[i++];
    let node: Node;
    if (t === undefined) throw new Error('表达式不完整');
    if (t === '(') { node = or(); need(')'); }
    else if (t === '!') { const a = atom(); node = s => !a(s); }
    else if (t === '-') { const a = atom(); node = s => -num(a(s)); }
    else if (/^\d/.test(t)) { const v = Number(t); node = () => v; }
    else if (/^['"]/.test(t)) { const v = t.slice(1, -1); node = () => v; }
    else if (t === 'true' || t === 'false') { const v = t === 'true'; node = () => v; }
    else if (/^[\p{L}_]/u.test(t)) {
      if (eat('(')) {
        const fn = Object.prototype.hasOwnProperty.call(functions, t) ? functions[t]! : null;
        if (!fn) throw new Error(`没有函数「${t}」`);
        const args: Node[] = [];
        if (!eat(')')) { do args.push(or()); while (eat(',')); need(')'); }
        node = s => fn(args.map(a => a(s)));
      } else {
        node = s => field(s, t);
        while (eat('.')) {
          const key = tokens[i++];
          if (!key || !/^[\p{L}_]/u.test(key)) throw new Error('「.」后缺少字段名');
          const prev = node;
          node = s => field(prev(s), key);
        }
      }
    } else throw new Error(`表达式中「${t}」位置不对`);
    depth--;
    return node;
  };
  const chain = (next: () => Node, ops: Record<string, (a: Value, b: Value) => Value>) => (): Node => {
    let left = next();
    while (tokens[i] !== undefined && Object.prototype.hasOwnProperty.call(ops, tokens[i]!)) {
      const op = ops[tokens[i++]!]!, a = left, b = next();
      left = s => op(a(s), b(s));
    }
    return left;
  };
  const mul = chain(atom, { '*': (a, b) => num(a) * num(b), '/': (a, b) => num(b) ? num(a) / num(b) : 0, '%': (a, b) => num(b) ? num(a) % num(b) : 0 });
  const add = chain(mul, { '+': (a, b) => num(a) + num(b), '-': (a, b) => num(a) - num(b) });
  const cmp = chain(add, {
    '<': (a, b) => num(a) < num(b), '>': (a, b) => num(a) > num(b), '<=': (a, b) => num(a) <= num(b), '>=': (a, b) => num(a) >= num(b),
    '==': (a, b) => a === b, '!=': (a, b) => a !== b,
  });
  const and = chain(cmp, { '&&': (a, b) => !!a && !!b });
  const or = chain(and, { '||': (a, b) => !!a || !!b });
  const root = or();
  if (i < tokens.length) throw new Error(`表达式末尾多出「${tokens[i]}」`);
  return root;
}

const cache = new Map<string, Node>();
function node(source: string): Node {
  let n = cache.get(source);
  if (!n) {
    n = compile(source);
    if (cache.size > 500) cache.clear();
    cache.set(source, n);
  }
  return n;
}

export const check = (source: string): void => { node(source); };
export const test = (source: string, scope: Scope): boolean => !!node(source)(scope);
export const evaluate = (source: string, scope: Scope): number => num(node(source)(scope));
