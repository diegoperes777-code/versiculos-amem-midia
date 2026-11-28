import numpy as np, wave, sys
sr=44100; dur=15.0; n=int(sr*dur); out=np.zeros(n)
def tri(f,t): return 2*np.abs(2*((t*f)%1)-1)-1
def note(start,length,freq,vol=.18,kind='tri'):
    s=int(start*sr); L=int(length*sr); t=np.arange(L)/sr
    w=tri(freq,t) if kind=='tri' else np.sin(2*np.pi*freq*t)
    env=np.minimum(1,t/0.01)*np.exp(-t*3.2)
    seg=w*env*vol; e=min(n,s+L); out[s:e]+=seg[:e-s]
N={'C4':261.63,'D4':293.66,'E4':329.63,'F4':349.23,'G4':392.0,'A4':440.0,'B4':493.88,'C5':523.25,'D5':587.33,'E5':659.25,'G5':783.99,'C3':130.81,'F3':174.61,'G3':196.0,'A3':220.0}
beat=0.3
mel=['C5','E5','G5','E5','D5','F4','A4','D5','C5','E5','G5','C5','B4','G4','D5','C5']
chords=['C3','F3','G3','C3']
t=0.0; i=0
while t<dur-0.3:
    note(t,beat*0.9,N[mel[i%16]],.16)
    if i%4==0: note(t,beat*3.8,N[chords[(i//4)%4]],.22,'sin'); note(t,beat*3.8,N[chords[(i//4)%4]]*1.5,.10,'sin')
    if i%2==1: # soft shaker
        s=int(t*sr);L=int(.05*sr);out[s:s+L]+=np.random.randn(L)*np.exp(-np.arange(L)/sr*80)*.04
    t+=beat; i+=1
def sweep(start,f0,f1,length,vol=.25):
    s=int(start*sr);L=int(length*sr);tt=np.arange(L)/sr;f=np.linspace(f0,f1,L);ph=2*np.pi*np.cumsum(f)/sr
    out[s:s+L]+=np.sin(ph)*np.sin(np.pi*tt/length)*vol
sweep(4.8,300,1200,0.45)            # throw "fiuu"
for k in range(4): sweep(11.25+k*0.555,180,520,0.18,.22)  # jumps "boing"
for k in range(7): note(11.3+k*.3,.12,1046.5,.12,'sin')  # hearts pops
sweep(8.4,500,900,.12,.2); sweep(8.55,500,900,.12,.2)   # "au au"-ish
fade=int(.8*sr); out[-fade:]*=np.linspace(1,0,fade)
out=out/np.max(np.abs(out))*0.8
with wave.open(sys.argv[1],'w') as w:
    w.setnchannels(1);w.setsampwidth(2);w.setframerate(sr);w.writeframes((out*32767).astype(np.int16).tobytes())
