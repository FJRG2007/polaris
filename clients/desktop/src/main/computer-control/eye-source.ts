/**
 * The Windows helper that looks at this computer: which windows are on screen
 * and whose they are, what a window holds (UI Automation), a screenshot with
 * everything not allowed painted black, and whether somebody is at the
 * computer, told apart from Polar's own input by its mark. It never types or
 * clicks (`main/input-helper.ts` does that).
 *
 * Compiled by PowerShell as it starts, as the input helper is, so nothing has
 * to be built, shipped or signed. One request per line, tab separated, one JSON
 * line back. C# 5. Keep it short: it travels as `-EncodedCommand`, and Windows
 * cuts a command line at 32767 characters.
 */

const TYPE = "PolarisEye";

const SOURCE = String.raw`
using System;using System.Text;using System.IO;using System.Threading;using System.Collections.Generic;
using System.Runtime.InteropServices;using System.Drawing;using System.Drawing.Imaging;using System.Windows.Automation;
public static class PolarisEye{
[StructLayout(LayoutKind.Sequential)]struct RC{public int l,t,r,b;}
[StructLayout(LayoutKind.Sequential)]struct LII{public uint size,time;}
delegate bool EP(IntPtr h,IntPtr p);
const string U="user32.dll",K="kernel32.dll";
[DllImport(U)]static extern bool EnumWindows(EP f,IntPtr p);
[DllImport(U)]static extern bool EnumChildWindows(IntPtr h,EP f,IntPtr p);
[DllImport(U)]static extern bool IsWindowVisible(IntPtr h);
[DllImport(U)]static extern bool IsIconic(IntPtr h);
[DllImport(U)]static extern bool GetWindowRect(IntPtr h,out RC r);
[DllImport(U,CharSet=CharSet.Unicode)]static extern int GetWindowText(IntPtr h,StringBuilder s,int n);
[DllImport(U,CharSet=CharSet.Unicode)]static extern int GetClassName(IntPtr h,StringBuilder s,int n);
[StructLayout(LayoutKind.Sequential)]struct PT{public int x,y;}
[DllImport(U)]static extern bool GetCursorPos(out PT p);
[DllImport(U)]static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
[DllImport(U)]static extern int GetWindowLong(IntPtr h,int i);
[DllImport(U)]static extern bool GetWindowDisplayAffinity(IntPtr h,out uint a);
[DllImport(U)]static extern IntPtr GetForegroundWindow();
[DllImport(U)]static extern bool SetForegroundWindow(IntPtr h);
[DllImport(U)]static extern bool ShowWindow(IntPtr h,int c);
[DllImport(U)]static extern bool GetLastInputInfo(ref LII i);
[DllImport(U)]static extern IntPtr OpenInputDesktop(uint f,bool i,uint a);
[DllImport(U)]static extern bool CloseDesktop(IntPtr h);
delegate IntPtr LL(int n,IntPtr w,IntPtr l);
[DllImport(U)]static extern IntPtr SetWindowsHookEx(int id,LL f,IntPtr m,uint t);
[DllImport(U)]static extern IntPtr CallNextHookEx(IntPtr h,int n,IntPtr w,IntPtr l);
[DllImport(U)]static extern int GetMessage(IntPtr m,IntPtr h,uint a,uint b);
[DllImport(K,CharSet=CharSet.Unicode)]static extern IntPtr GetModuleHandle(string n);
[DllImport(U)]static extern int GetSystemMetrics(int i);
[DllImport(U)]static extern bool SetProcessDpiAwarenessContext(IntPtr v);
[DllImport("dwmapi.dll")]static extern int DwmGetWindowAttribute(IntPtr h,int a,out RC r,int n);
[DllImport("dwmapi.dll",EntryPoint="DwmGetWindowAttribute")]static extern int DwmGetInt(IntPtr h,int a,out int v,int n);
[DllImport(K)]static extern IntPtr OpenProcess(uint a,bool i,uint pid);
[DllImport(K)]static extern bool CloseHandle(IntPtr h);
[DllImport(K,CharSet=CharSet.Unicode)]static extern bool QueryFullProcessImageName(IntPtr p,uint f,StringBuilder s,ref int n);
static readonly object Out=new object();
static void Say(string s){lock(Out){Console.Out.WriteLine(s);Console.Out.Flush();}}
static string Q(string s){var b=new StringBuilder("\"");foreach(char c in s??""){if(c=='"'||c=='\\')b.Append('\\').Append(c);else if(c<32||c>126)b.Append("\\u").Append(((int)c).ToString("x4"));else b.Append(c);}return b.Append('"').ToString();}
static string B(bool v){return v?"true":"false";}
static string Cut(string s){return s==null?"":s.Length>120?s.Substring(0,120):s;}
static string Program(uint pid){var h=OpenProcess(0x1000,false,pid);if(h==IntPtr.Zero)return "";try{var s=new StringBuilder(1024);int n=1024;return QueryFullProcessImageName(h,0,s,ref n)?s.ToString():"";}finally{CloseHandle(h);}}
static string Owner(IntPtr h){uint pid;GetWindowThreadProcessId(h,out pid);var path=Program(pid);
if(path.EndsWith("ApplicationFrameHost.exe",StringComparison.OrdinalIgnoreCase)){var inner="";EnumChildWindows(h,delegate(IntPtr c,IntPtr p){uint id;GetWindowThreadProcessId(c,out id);if(id!=pid){inner=Program(id);return false;}return true;},IntPtr.Zero);return inner;}return path;}
static string Windows(){var b=new StringBuilder("[");var front=GetForegroundWindow();int count=0;
EnumWindows(delegate(IntPtr h,IntPtr p){int cloaked=0;RC r;if(!IsWindowVisible(h)||IsIconic(h))return true;DwmGetInt(h,14,out cloaked,4);if(cloaked!=0)return true;
if(DwmGetWindowAttribute(h,9,out r,16)!=0)GetWindowRect(h,out r);if(r.r-r.l<2||r.b-r.t<2)return true;
var t=new StringBuilder(300);GetWindowText(h,t,300);var cls=new StringBuilder(100);GetClassName(h,cls,100);int ex=GetWindowLong(h,-20);uint aff=0;GetWindowDisplayAffinity(h,out aff);
if(count>0)b.Append(',');count++;b.Append("{\"h\":").Append(h.ToInt64()).Append(",\"path\":").Append(Q(Owner(h))).Append(",\"title\":").Append(Q(t.ToString())).Append(",\"cls\":").Append(Q(cls.ToString()))
.Append(",\"r\":[").Append(r.l).Append(',').Append(r.t).Append(',').Append(r.r-r.l).Append(',').Append(r.b-r.t).Append("],\"front\":").Append(B(h==front))
.Append(",\"through\":").Append(B((ex&0x80020)==0x80020)).Append(",\"unseen\":").Append(B(aff==0x11)).Append('}');return count<200;},IntPtr.Zero);
return b.Append(']').ToString();}
static string Tree(IntPtr h){var cache=new CacheRequest();cache.Add(AutomationElement.NameProperty);cache.Add(AutomationElement.ControlTypeProperty);cache.Add(AutomationElement.BoundingRectangleProperty);
cache.Add(AutomationElement.IsPasswordProperty);cache.Add(AutomationElement.IsEnabledProperty);cache.Add(ValuePattern.Pattern);cache.Add(ValuePattern.ValueProperty);
var b=new StringBuilder("[");int count=0;using(cache.Activate()){var all=AutomationElement.FromHandle(h).FindAll(TreeScope.Descendants,new PropertyCondition(AutomationElement.IsOffscreenProperty,false));
foreach(AutomationElement e in all){if(count>=400)break;var r=e.Cached.BoundingRectangle;if(r.IsEmpty||r.Width<2||r.Height<2)continue;bool secret=e.Cached.IsPassword;string name=Cut(e.Cached.Name),value="";object o;
if(!secret&&e.TryGetCachedPattern(ValuePattern.Pattern,out o))value=Cut(((ValuePattern)o).Cached.Value);
var type=e.Cached.ControlType.ProgrammaticName.Replace("ControlType.","").ToLowerInvariant();if(!secret&&name==""&&value==""&&(type=="pane"||type=="group"||type=="custom"||type=="image"))continue;
if(count>0)b.Append(',');count++;b.Append("{\"type\":").Append(Q(type)).Append(",\"name\":").Append(Q(name)).Append(",\"value\":").Append(Q(value))
.Append(",\"r\":[").Append((int)r.X).Append(',').Append((int)r.Y).Append(',').Append((int)r.Width).Append(',').Append((int)r.Height).Append("],\"password\":").Append(B(secret))
.Append(",\"enabled\":").Append(B(e.Cached.IsEnabled)).Append('}');}}return b.Append(']').ToString();}
static string Page(IntPtr h){var b=new StringBuilder("[");int count=0;var all=AutomationElement.FromHandle(h).FindAll(TreeScope.Descendants,new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Document));
foreach(AutomationElement e in all){object o;if(count>=10)break;if(!e.TryGetCurrentPattern(ValuePattern.Pattern,out o))continue;var v=((ValuePattern)o).Current.Value;if(string.IsNullOrEmpty(v))continue;
if(count>0)b.Append(',');count++;b.Append(Q(v.Length>300?v.Substring(0,300):v));}return b.Append(']').ToString();}
static IEnumerable<Rectangle> Rects(string s){foreach(var part in s.Split(';')){var v=part.Split(',');if(v.Length==4)yield return new Rectangle(int.Parse(v[0]),int.Parse(v[1]),int.Parse(v[2]),int.Parse(v[3]));}}
static string Capture(string[] p){var area=new Rectangle(int.Parse(p[2]),int.Parse(p[3]),int.Parse(p[4]),int.Parse(p[5]));int max=int.Parse(p[6]);
using(var shot=new Bitmap(area.Width,area.Height))using(var kept=new Bitmap(area.Width,area.Height)){
using(var g=Graphics.FromImage(kept)){g.Clear(Color.Black);if(p[7]!="-"){using(var s=Graphics.FromImage(shot))s.CopyFromScreen(area.Location,Point.Empty,area.Size);
foreach(var r in Rects(p[7])){var at=new Rectangle(r.X-area.X,r.Y-area.Y,r.Width,r.Height);g.DrawImage(shot,at,at,GraphicsUnit.Pixel);}
foreach(var r in Rects(p[8]))g.FillRectangle(Brushes.Black,r.X-area.X,r.Y-area.Y,r.Width,r.Height);}}
int w=Math.Min(max,area.Width),hh=Math.Max(1,(int)((long)area.Height*w/area.Width));
using(var small=new Bitmap(kept,w,hh))using(var m=new MemoryStream()){var q=new EncoderParameters(1);q.Param[0]=new EncoderParameter(System.Drawing.Imaging.Encoder.Quality,60L);
ImageCodecInfo jpeg=null;foreach(var c in ImageCodecInfo.GetImageEncoders())if(c.MimeType=="image/jpeg")jpeg=c;small.Save(m,jpeg,q);
return "{\"data\":"+Q(Convert.ToBase64String(m.ToArray()))+",\"width\":"+w+",\"height\":"+hh+"}";}}}
static string State(){var d=OpenInputDesktop(0,false,1);bool locked=d==IntPtr.Zero;if(!locked)CloseDesktop(d);var i=new LII();i.size=8;GetLastInputInfo(ref i);
if(!locked){uint pid;GetWindowThreadProcessId(GetForegroundWindow(),out pid);locked=Program(pid).EndsWith("LockApp.exe",StringComparison.OrdinalIgnoreCase);}
bool secret=false;string focus="null";try{var f=AutomationElement.FocusedElement.Current;secret=f.IsPassword;focus="{\"type\":"+Q(f.ControlType.ProgrammaticName.Replace("ControlType.","").ToLowerInvariant())+",\"name\":"+Q(Cut(f.Name))+"}";}catch(Exception){}
PT at;GetCursorPos(out at);
return "{"+(hooked?"\"personMs\":"+(person==0?1000000000u:unchecked((uint)(Environment.TickCount-person)))+",":"")+"\"locked\":"+B(locked)+",\"idleMs\":"+unchecked((uint)Environment.TickCount-i.time)+",\"password\":"+B(secret)+",\"focus\":"+focus+",\"cursor\":["+at.x+","+at.y+"],\"screen\":["+GetSystemMetrics(76)+","+GetSystemMetrics(77)+","+GetSystemMetrics(78)+","+GetSystemMetrics(79)+"]}";}
static int person;static bool hooked,esc;static LL keys,mice;
static bool Theirs(int n,IntPtr l,int at){if(n<0||Marshal.ReadIntPtr(l,at).ToInt64()==0x504C5253)return false;person=Environment.TickCount;return true;}
static void Watch(){var m=GetModuleHandle(null);
keys=delegate(int n,IntPtr w,IntPtr l){if(Theirs(n,l,16)&&Marshal.ReadInt32(l)==27){bool d=((int)w&1)==0;if(d&&!esc)Say("{\"event\":\"esc\"}");esc=d;}return CallNextHookEx(IntPtr.Zero,n,w,l);};
mice=delegate(int n,IntPtr w,IntPtr l){Theirs(n,l,IntPtr.Size==8?24:20);return CallNextHookEx(IntPtr.Zero,n,w,l);};
hooked=SetWindowsHookEx(13,keys,m,0)!=IntPtr.Zero&&SetWindowsHookEx(14,mice,m,0)!=IntPtr.Zero;
var at=Marshal.AllocHGlobal(64);while(GetMessage(at,IntPtr.Zero,0,0)>0){}}
public static void Run(){try{SetProcessDpiAwarenessContext(new IntPtr(-4));}catch{}
var t=new Thread(Watch);t.IsBackground=true;t.Start();string line;
while((line=Console.In.ReadLine())!=null){var p=line.Split('\t');if(p.Length<2)continue;try{string v;
if(p[0]=="windows")v=Windows();else if(p[0]=="tree")v=Tree(new IntPtr(long.Parse(p[2])));else if(p[0]=="capture")v=Capture(p);else if(p[0]=="state")v=State();else if(p[0]=="page")v=Page(new IntPtr(long.Parse(p[2])));
else if(p[0]=="focus"){var h=new IntPtr(long.Parse(p[2]));if(IsIconic(h))ShowWindow(h,9);v=B(SetForegroundWindow(h));}else continue;
Say("{\"id\":"+int.Parse(p[1])+",\"value\":"+v+"}");}catch(Exception){Say("{\"id\":"+int.Parse(p[1])+",\"error\":true}");}}}}
`;

/** The script PowerShell runs: compile the helper, then serve requests. */
export function eyeScript(): string {
    return [
        "$ProgressPreference='SilentlyContinue'",
        "Add-Type -AssemblyName System.Drawing,UIAutomationClient,UIAutomationTypes,WindowsBase",
        "$refs=@([System.Drawing.Bitmap],[System.Windows.Automation.AutomationElement],[System.Windows.Automation.ControlType],[System.Windows.Rect])|ForEach-Object{$_.Assembly.Location}",
        `Add-Type -ReferencedAssemblies $refs -TypeDefinition @'\n${SOURCE.trim()}\n'@`,
        `[${TYPE}]::Run()`
    ].join("\n");
}
