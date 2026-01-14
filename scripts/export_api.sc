// scripts/export_api.sc
import io.shiftleft.semanticcpg.language._
import better.files.File
import ujson._

def usage(): Unit = {
  println("[export_api] Usage: provide parameters via system property '-J-Djoern.script.parameters' or environment variable 'JOERN_SCRIPT_PARAMETERS'.")
  println("[export_api] Required: cpg=<path>,out=<path>. Optional: other k=v pairs.")
  println("[export_api] Example: JOERN_SCRIPT_PARAMETERS='cpg=/path/to.cpg.bin.zip,out=/path/to.json' joern --script scripts/export_api.sc")
}

val propParams = Option(System.getProperty("joern.script.parameters")).filter(_.nonEmpty)
val envParams  = Option(System.getenv("JOERN_SCRIPT_PARAMETERS")).filter(_.nonEmpty)

val paramsSrc = propParams.orElse(envParams)

val pm: Map[String, String] = paramsSrc match {
  case Some(s) =>
    val src = if (propParams.isDefined) "system property joern.script.parameters" else "environment variable JOERN_SCRIPT_PARAMETERS"
    println(s"[export_api] reading parameters from ${src}")
    s.split(",").iterator.flatMap { kv =>
      kv.split("=", 2) match {
        case Array(k, v) => Some(k.trim -> v.trim)
        case _ =>
          println(s"[export_api][warn] skipping malformed kv: '${kv}'")
          None
      }
    }.toMap
  case None =>
    println("[export_api][error] no parameters provided in 'joern.script.parameters' or 'JOERN_SCRIPT_PARAMETERS'.")
    usage()
    System.exit(1)
    Map.empty[String, String]
}

val cpgPath: String = pm.get("cpg") match {
  case Some(v) => v
  case None =>
    println("[export_api][error] missing required param: cpg")
    usage()
    System.exit(1)
    ""
}

val outPath: String = pm.get("out") match {
  case Some(v) => v
  case None =>
    println("[export_api][error] missing required param: out")
    usage()
    System.exit(1)
    ""
}

println(s"[export_api] loading cpg: " + cpgPath)
importCpg(cpgPath)

val items = cpg.method.l.map { m =>
  Obj(
    "fullName"   -> Str(m.fullName),
    "name"       -> Str(m.name),
    "signature"  -> Str(Option(m.signature).getOrElse("")),
    "file"       -> Str(Option(m.filename).getOrElse("")),
    "line"       -> Num(m.lineNumber.map(_.toDouble).getOrElse(-1d)),
    "params"     -> Arr(m.parameter.map(p => Str(p.code)).toSeq:_*),
    "returns"    -> Str(Option(m.methodReturn.typeFullName).getOrElse("")),
    "calls"      -> Arr(m.ast.isCall.name.l.distinct.map(Str(_)):_*),
    "snippet"    -> Str(Option(m.code).getOrElse(""))
  )
}

File(outPath).overwrite(Arr(items:_*).render())
println(s"[export_api] wrote: " + outPath + s"  size=${items.size}")
