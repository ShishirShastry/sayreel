import gi,sys
gi.require_version('Gtk','3.0');gi.require_version('WebKit2','4.1')
from gi.repository import Gtk,WebKit2,GLib
w=Gtk.Window();v=WebKit2.WebView();s=v.get_settings()
for p in('enable-media-stream','enable-webrtc','enable-webgl','enable-media-capabilities'):
    try:s.set_property(p,True)
    except Exception as e:print(p,e)
def t(*a):
    x=v.get_title() or ''
    if x.startswith('DONE'):print(x[5:]);Gtk.main_quit()
v.connect('notify::title',t);w.add(v);w.set_default_size(900,600);w.show_all()
v.load_uri('http://localhost:8099/probe.html');GLib.timeout_add_seconds(70,Gtk.main_quit);Gtk.main()
