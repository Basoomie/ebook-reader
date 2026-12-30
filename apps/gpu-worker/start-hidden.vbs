' Starts the ttsu Reader GPU worker's launcher without a console window (the Startup
' shortcut runs this). 75: a new version was installed, the launcher starts again as that one.
' The log is C:\ttsu-worker\logs\worker.log.
Set shell = CreateObject("WScript.Shell")
here = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
Do
  code = shell.Run("node """ & here & "\app\launcher.js""", 0, True)
Loop While code = 75
