const bannedModule =
  /(?:^|\/)afteruseeffect(?:\.[cm]?[jt]sx?)?(?:\/index(?:\.[cm]?[jt]sx?)?)?$/iu;

function staticText(node) {
  if (node?.type === "Literal" && typeof node.value === "string")
    return node.value;
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0)
    return node.quasis[0].value.cooked;
  if (node?.type === "BinaryExpression" && node.operator === "+") {
    const left = staticText(node.left);
    const right = staticText(node.right);
    if (typeof left === "string" && typeof right === "string")
      return left + right;
  }
}

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      banned: "Use a supported subscription API instead of afterUseEffect.",
    },
  },
  create(context) {
    const reported = new WeakSet();
    function report(node) {
      if (!reported.has(node)) {
        reported.add(node);
        context.report({ node, messageId: "banned" });
      }
    }
    function checkName(node, value) {
      if (typeof value === "string" && value.toLowerCase() === "afteruseeffect")
        report(node);
    }
    function checkText(node) {
      checkName(node, staticText(node));
    }
    function checkModule(node) {
      const value = staticText(node);
      if (typeof value === "string" && bannedModule.test(value)) report(node);
    }
    return {
      "Identifier, PrivateIdentifier, JSXIdentifier"(node) {
        checkName(node, node.name);
      },
      "MemberExpression[computed=true]"(node) {
        checkText(node.property);
      },
      "Property, MethodDefinition, PropertyDefinition, TSPropertySignature, TSMethodSignature, TSAbstractMethodDefinition, TSAbstractPropertyDefinition"(
        node,
      ) {
        checkText(node.key);
      },
      ImportSpecifier(node) {
        checkText(node.imported);
      },
      ExportSpecifier(node) {
        checkText(node.exported);
        checkText(node.local);
      },
      "ImportDeclaration, ImportExpression, ExportNamedDeclaration, ExportAllDeclaration"(
        node,
      ) {
        checkModule(node.source);
        if (node.exported) checkText(node.exported);
      },
      TSExternalModuleReference(node) {
        checkModule(node.expression);
      },
      'CallExpression[callee.type="Identifier"][callee.name="require"]'(node) {
        checkModule(node.arguments[0]);
      },
    };
  },
};
