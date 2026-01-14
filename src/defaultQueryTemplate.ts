export const DEFAULT_QUERY_TEMPLATE = `// queries/TEMPLATE.sc
import io.shiftleft.semanticcpg.language._
import io.shiftleft.semanticcpg.language.locationCreator
import io.joern.dataflowengineoss.language._
import io.shiftleft.codepropertygraph.generated.nodes.CfgNode
import better.files.File
import ujson._
import scala.collection.mutable
import scala.util.Try

val rawParamsProp = Option(System.getProperty("joern.script.parameters")).map(_.trim).filter(_.nonEmpty)
val rawParamsEnv  = Option(System.getenv("JOERN_SCRIPT_PARAMETERS")).map(_.trim).filter(_.nonEmpty)
val rawParams = rawParamsProp.orElse(rawParamsEnv).getOrElse {
  println("[TEMPLATE] missing joern.script.parameters property or JOERN_SCRIPT_PARAMETERS env")
  sys.error("missing joern script parameters")
}

val pm = rawParams
  .split(",")
  .map(_.split("=",2))
  .collect{ case Array(k,v) => k -> v }
  .toMap

val cpgPath = pm("cpg")
val outPath = pm("out")

println(s"[TEMPLATE] loading CPG: " + cpgPath)
importCpg(cpgPath)

def safeStr(value: String): String = Option(value).getOrElse("")
def safeLineNumber(value: Option[java.lang.Integer]): Double =
  value.map(_.doubleValue()).getOrElse(-1d)

def nodeMethod(node: CfgNode) = Option(node.method)
def nodeMethodName(node: CfgNode): String = nodeMethod(node).map(_.name).getOrElse("")
def nodeLocation(node: CfgNode) = Option(node.location)
def nodeFilename(node: CfgNode): String =
  nodeLocation(node).map(_.filename).getOrElse("")
def nodeLineNumber(node: CfgNode): Option[java.lang.Integer] =
  nodeLocation(node)
    .flatMap(_.lineNumber)
    .map(value => java.lang.Integer.valueOf(value))

def nodeLine(node: CfgNode): Double =
  safeLineNumber(nodeLineNumber(node))

def nodeToJson(node: CfgNode): Obj = {
  Obj(
    "id" -> Num(node.id.toDouble),
    "code" -> Str(safeStr(node.code)),
    "file" -> Str(nodeFilename(node)),
    "line" -> Num(nodeLine(node)),
    "type" -> Str(safeStr(node.label)),
    "method" -> Str(nodeMethodName(node)),
    "controls" -> Arr()
  )
}

// === 由 LLM 或手工替换的部分 START ===
// {{SOURCE}}

// {{SINK}}

// {{SANITIZER}}

// === 由 LLM 或手工替换的部分 END ===

val flows = sink.reachableByFlows(source).l
val seenPairs = mutable.HashSet.empty[(Long, Long)]
val sourcePattern = sourceRegex.r.pattern
val sinkPattern = sinkRegex.r.pattern

val findings = flows.filterNot(isSanitizedPath).flatMap { path =>
  val nodes = path.elements.collect { case cfg: CfgNode => cfg }
  for {
    srcNode  <- nodes.headOption
    sinkNode <- nodes.lastOption
    srcMethodName = nodeMethodName(srcNode)
    sinkMethodName = nodeMethodName(sinkNode)
    if sourcePattern.matcher(srcMethodName).matches()
    if sinkPattern.matcher(sinkMethodName).matches()
    key = (srcNode.id, sinkNode.id)
    if seenPairs.add(key)
  } yield {
    val srcFile = nodeFilename(srcNode)
    val srcLine = nodeLine(srcNode)
    val sinkFile = nodeFilename(sinkNode)
    val sinkLine = nodeLine(sinkNode)
    Obj(
      "src"       -> Str(srcNode.code),
      "srcLoc"    -> Str(s"\${srcFile}:\${srcLine.toInt}"),
      "sink"      -> Str(s"\${sinkNode.code}"),
      "sinkLoc"   -> Str(s"\${sinkFile}:\${sinkLine.toInt}"),
      "path"      -> Arr(nodes.map(n => Str(n.code)).toSeq:_*),
      "pathNodes" -> Arr(nodes.map(nodeToJson).toSeq:_*)
    )
  }
}
println(s"[TEMPLATE] total flows: " + findings.size)

val outFile = File(outPath)
outFile.parent.createDirectories()
outFile.overwrite(Arr(findings:_*).render(2))
println(s"[TEMPLATE] wrote " + outPath + " count=" + findings.size)
`;
