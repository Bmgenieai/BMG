/**
 * Infer a safe, human-friendly {{first_name}} greeting from a manually entered email address
 * when the recipient is not yet in the CRM.
 *
 * Rules:
 * 1. Generic/role-based inbox (info@, contact@, sales@, support@, team@, etc.) -> "Team"
 * 2. Personal address (john.doe@, nabeelhassan@, nabeeliqbal5024@) -> inferred First Name (e.g. "John", "Nabeel")
 * 3. Low-confidence / ambiguous / gibberish / business handle -> "there"
 */

const GENERIC_INBOX_WORDS = new Set([
  'info',
  'information',
  'contact',
  'contactus',
  'hello',
  'hi',
  'hey',
  'team',
  'support',
  'help',
  'helpdesk',
  'sales',
  'marketing',
  'admin',
  'administrator',
  'office',
  'frontdesk',
  'reception',
  'desk',
  'general',
  'enquiries',
  'enquiry',
  'inquiries',
  'inquiry',
  'mail',
  'email',
  'welcome',
  'connect',
  'reach',
  'getintouch',
  'care',
  'customercare',
  'customerservice',
  'service',
  'services',
  'clientservices',
  'clients',
  'billing',
  'accounts',
  'accounting',
  'finance',
  'orders',
  'bookings',
  'booking',
  'reservations',
  'appointments',
  'schedule',
  'scheduling',
  'hr',
  'careers',
  'jobs',
  'recruiting',
  'recruitment',
  'talent',
  'media',
  'press',
  'pr',
  'partners',
  'partnerships',
  'business',
  'biz',
  'bd',
  'growth',
  'ops',
  'operations',
  'management',
  'mgmt',
  'studio',
  'studios',
  'agency',
  'realty',
  'realestate',
  'homes',
  'properties',
  'property',
  'listing',
  'listings',
  'broker',
  'brokerage',
  'realtor',
  'realtors',
  'photography',
  'photo',
  'photos',
  'visuals',
  'tours',
  'staging',
  'design',
  'designs',
  'creative',
  'feedback',
  'news',
  'newsletter',
  'noreply',
  'donotreply',
  'webmaster',
  'postmaster',
  'hostmaster',
  'abuse',
  'security',
  'privacy',
  'legal',
  'compliance',
  'staff',
  'crew',
  'group',
  'associates',
  'advisors',
  'consultants',
  'solutions',
]);

const GENERIC_PREFIX_TOKENS = new Set([
  'info',
  'contact',
  'sales',
  'support',
  'hello',
  'team',
  'office',
  'admin',
  'marketing',
  'bookings',
  'booking',
  'enquiries',
  'enquiry',
  'inquiries',
  'inquiry',
  'help',
  'billing',
  'accounts',
  'service',
  'services',
  'careers',
  'jobs',
  'hr',
  'media',
  'press',
  'noreply',
  'donotreply',
]);

const HONORIFICS = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'prof']);

const NON_NAME_WORDS = new Set([
  'the',
  'my',
  'our',
  'your',
  'best',
  'top',
  'pro',
  'new',
  'vip',
  'real',
  'home',
  'house',
  'lux',
  'luxury',
  'digital',
  'online',
  'global',
  'local',
  'official',
  'ceo',
  'cto',
  'cfo',
  'coo',
  'founder',
  'owner',
  'agent',
  'agents',
  'broker',
  'realtor',
  'tech',
  'app',
  'web',
  'dev',
  'test',
  'testing',
  'user',
  'guest',
  'demo',
  'gmail',
  'yahoo',
  'outlook',
  'hotmail',
  'icloud',
  'proton',
  'company',
  'corp',
  'inc',
  'llc',
  'ltd',
  'shop',
  'store',
  'market',
  'estate',
  'estates',
  'capital',
  'ventures',
  'consulting',
  'retouch',
  'retouching',
  'editing',
  'edits',
  'virtual',
  'aerial',
  'drone',
  'video',
  'cinema',
  'film',
  'films',
  'production',
  'productions',
  'marketing',
  'brand',
  'branding',
  'social',
  'network',
  'works',
  'world',
  'zone',
  'hub',
  'lab',
  'labs',
  'box',
  'club',
  'page',
  'site',
  'portal',
  'cloud',
  'data',
  'auto',
  'smart',
  'prime',
  'elite',
  'premier',
  'apex',
  'summit',
  'horizon',
  'metro',
  'urban',
  'coastal',
  'valley',
  'alaska',
  'texas',
  'florida',
  'california',
  'newyork',
  'london',
  'dubai',
  'toronto',
  'sydney',
]);

const BUSINESS_SUBSTRINGS = [
  'realestate',
  'realty',
  'realtor',
  'property',
  'properties',
  'photography',
  'retouching',
  'marketing',
  'solutions',
  'management',
  'consulting',
  'production',
  'brokerage',
  'staging',
  'luxury',
  'digital',
  'agency',
  'studio',
  'visuals',
  'homes',
  'listing',
  'official',
  'support',
  'service',
  'contact',
  'noreply',
];

/**
 * Curated common first names (US/UK/EU + South Asian/Middle Eastern) for confident
 * extraction from concatenated personal emails like "nabeelhassan@" or "nabeeliqbal5024@".
 */
const COMMON_FIRST_NAMES_LIST = [
  // South Asian / Pakistani / Middle Eastern
  'aadil', 'aamir', 'aaron', 'aayush', 'abbas', 'abdul', 'abdullah', 'abid', 'abrar', 'adam',
  'adeel', 'adil', 'adnan', 'affan', 'afnan', 'aftab', 'afzal', 'ahmad', 'ahmed', 'ahsan',
  'aisha', 'ajay', 'akbar', 'akram', 'alisha', 'ali', 'amjad', 'ammar', 'amna', 'anam',
  'anas', 'anees', 'anjum', 'anwar', 'aqeel', 'aqib', 'aqsa', 'areeba', 'arif', 'arjun',
  'arman', 'arsalan', 'arslan', 'asad', 'asghar', 'ashfaq', 'ashraf', 'asif', 'asim', 'asma',
  'atif', 'awais', 'ayesha', 'azhar', 'azim', 'babar', 'badar', 'bakhtawar', 'basit', 'bilal',
  'burhan', 'bushra', 'danish', 'daniyal', 'dawood', 'ehsan', 'emaan', 'eman', 'fahad', 'fahim',
  'faheem', 'faisal', 'faizan', 'farah', 'farhan', 'farid', 'farooq', 'farrukh', 'farwa', 'fatima',
  'fawad', 'fiza', 'furqan', 'ghulam', 'gulzar', 'habib', 'hadi', 'hafeez', 'hafiz', 'hafsa',
  'haider', 'haleema', 'hamid', 'hammad', 'hamza', 'hanan', 'hania', 'hanif', 'haris', 'haroon',
  'hasan', 'hashim', 'hasnain', 'hassan', 'hina', 'hira', 'humaira', 'humayun', 'hussain', 'ibrahim',
  'idrees', 'iftikhar', 'ihsan', 'ijaz', 'ikram', 'ilyas', 'imad', 'imran', 'inam', 'iqbal',
  'iqra', 'iram', 'irfan', 'ishaq', 'ismail', 'jahanzaib', 'jahangir', 'jalal', 'jamal', 'jameel',
  'jamil', 'jamshed', 'javeria', 'javed', 'jawad', 'junaid', 'kabir', 'kaleem', 'kamran', 'kanwal',
  'karan', 'karim', 'kashif', 'khadija', 'khalid', 'khurram', 'kiran', 'komal', 'laiba', 'latif',
  'lubna', 'luqman', 'maaz', 'madiha', 'maham', 'mahir', 'mahnoor', 'mahmood', 'majid', 'maliha',
  'malik', 'mansoor', 'maqbool', 'maria', 'mariam', 'maryam', 'masood', 'masud', 'mazhar', 'mehak',
  'mehmood', 'mehwish', 'mian', 'mishal', 'moazzam', 'mohammad', 'mohammed', 'mohsin', 'moiz',
  'momin', 'momina', 'mubashir', 'mudassar', 'muhammad', 'muhammed', 'mujahid', 'mukhtar', 'muneeb',
  'munir', 'murtaza', 'musa', 'musharraf', 'mustafa', 'muzammil', 'nabeel', 'nabil', 'nadeem',
  'nadia', 'naeem', 'nafees', 'naila', 'najeeb', 'nasir', 'nasreen', 'naveed', 'nawaz', 'nazia',
  'nazir', 'neha', 'nida', 'nikhil', 'nimra', 'noman', 'noor', 'nouman', 'numan', 'omar',
  'osama', 'owais', 'parvez', 'pervez', 'priya', 'qaisar', 'qaiser', 'qamar', 'qasim', 'rabia',
  'rafay', 'rafi', 'rafiq', 'raheel', 'rahim', 'rahul', 'raja', 'ramzan', 'rana', 'rashid',
  'rauf', 'raza', 'rehan', 'ridha', 'rida', 'rimsha', 'rizwan', 'rohan', 'rohit', 'rubina',
  'rukhsana', 'saad', 'saba', 'sabir', 'sadaf', 'sadia', 'sadiq', 'saeed', 'safdar', 'saffan',
  'sahab', 'sahar', 'sahil', 'saif', 'saima', 'sajid', 'sajjad', 'saleem', 'salim', 'salma',
  'salman', 'samar', 'sameer', 'samia', 'samina', 'samir', 'sana', 'sanam', 'sania', 'sanjay',
  'saqib', 'sara', 'sarah', 'sarfraz', 'sarmad', 'sarwar', 'saud', 'sehar', 'shabbir', 'shabnam',
  'shadab', 'shafiq', 'shah', 'shahbaz', 'shaheen', 'shahid', 'shahzad', 'shahzaib', 'shakeel',
  'shakil', 'shakir', 'shameem', 'shamim', 'shams', 'shanza', 'shaqib', 'sharif', 'shazia',
  'shazil', 'shehbaz', 'shehryar', 'shehzad', 'shoaib', 'shumaila', 'sidra', 'sikandar', 'sobia',
  'sohaib', 'sohail', 'suhail', 'sulaiman', 'suleman', 'sultan', 'sumaira', 'sumbul', 'sundas',
  'syed', 'syeda', 'tabassum', 'taha', 'tahir', 'tahira', 'taimoor', 'taimur', 'talal', 'talha',
  'tanveer', 'tanvir', 'tariq', 'tasleem', 'tayyab', 'tayyaba', 'tooba', 'touseef', 'tuba',
  'ubaid', 'umair', 'umar', 'umer', 'umme', 'urooj', 'usama', 'usman', 'uzair', 'uzma', 'varun',
  'vikram', 'vishal', 'wahab', 'waheed', 'wajid', 'waleed', 'wali', 'waqar', 'waqas', 'warda',
  'waseem', 'wasim', 'yahya', 'yaqoob', 'yasir', 'yasmeen', 'yasmin', 'younas', 'younis', 'yousaf',
  'yousuf', 'yusuf', 'zaheer', 'zahid', 'zahra', 'zaid', 'zain', 'zainab', 'zakir', 'zaman',
  'zara', 'zarak', 'zaryab', 'zeeshan', 'zoha', 'zohaib', 'zoya', 'zubair', 'zulfiqar', 'zunaira',

  // Western / International
  'abigail', 'abraham', 'adrian', 'adriana', 'aidan', 'aiden', 'alan', 'albert', 'alberto',
  'alec', 'alejandra', 'alejandro', 'alex', 'alexa', 'alexander', 'alexandra', 'alexis', 'alfred',
  'alice', 'alicia', 'alison', 'allan', 'allen', 'allison', 'ally', 'alvin', 'amanda', 'amber',
  'amelia', 'amy', 'ana', 'andre', 'andrea', 'andres', 'andrew', 'andy', 'angel', 'angela',
  'angelica', 'angelina', 'angie', 'anita', 'ann', 'anna', 'anne', 'annette', 'annie', 'anthony',
  'antonio', 'april', 'aria', 'ariana', 'ariel', 'arthur', 'ashlee', 'ashley', 'ashton', 'audrey',
  'austin', 'autumn', 'ava', 'avery', 'bailey', 'barbara', 'barry', 'becky', 'bella', 'ben',
  'benjamin', 'bennett', 'bernadette', 'bernard', 'beth', 'bethany', 'betsy', 'betty', 'beverly',
  'bianca', 'bill', 'billy', 'blair', 'blake', 'bob', 'bobby', 'bonnie', 'brad', 'bradley',
  'brady', 'brandi', 'brandon', 'brandy', 'brenda', 'brendan', 'brent', 'bret', 'brett', 'brian',
  'briana', 'brianna', 'bridget', 'brittany', 'brittney', 'brock', 'brooke', 'brooks', 'bruce',
  'bryan', 'bryant', 'bryce', 'byron', 'caitlin', 'caitlyn', 'caleb', 'callie', 'calvin',
  'cameron', 'camila', 'camille', 'candace', 'candice', 'cara', 'carl', 'carla', 'carlos',
  'carmen', 'carol', 'carole', 'carolina', 'caroline', 'carolyn', 'carrie', 'carson', 'carter',
  'casey', 'cassandra', 'cassidy', 'cassie', 'catherine', 'cathy', 'cecilia', 'celeste', 'celine',
  'chad', 'chandler', 'charlene', 'charles', 'charlie', 'charlotte', 'chase', 'chelsea', 'cheri',
  'cheryl', 'cheyenne', 'chloe', 'chris', 'christian', 'christina', 'christine', 'christopher',
  'christy', 'cindy', 'claire', 'clara', 'clarence', 'clark', 'claudia', 'clay', 'clayton',
  'cliff', 'clifford', 'clint', 'clinton', 'cody', 'colby', 'cole', 'coleman', 'colin', 'colleen',
  'collin', 'colton', 'conner', 'connie', 'connor', 'cooper', 'cora', 'corey', 'corinne', 'cory',
  'courtney', 'craig', 'cristian', 'cristina', 'crystal', 'curt', 'curtis', 'cynthia', 'daisy',
  'dakota', 'dale', 'dallas', 'dalton', 'damian', 'damien', 'damon', 'dan', 'dana', 'daniel',
  'daniela', 'daniella', 'danielle', 'danny', 'dante', 'daphne', 'darcy', 'darius', 'darlene',
  'darrell', 'darren', 'darryl', 'daryl', 'dave', 'david', 'dawn', 'dawson', 'dean', 'deanna',
  'debbie', 'deborah', 'debra', 'declan', 'deidre', 'delaney', 'delia', 'denise', 'dennis',
  'derek', 'derrick', 'desiree', 'destiny', 'devin', 'devon', 'dewey', 'diana', 'diane', 'dianna',
  'dianne', 'diego', 'dillon', 'dina', 'dominic', 'dominick', 'dominique', 'don', 'donald',
  'donna', 'donnie', 'donovan', 'dora', 'doreen', 'doris', 'dorothy', 'doug', 'douglas', 'drake',
  'drew', 'duane', 'dustin', 'dwayne', 'dwight', 'dylan', 'earl', 'eddie', 'eden', 'edgar',
  'edith', 'edmond', 'edmund', 'eduardo', 'edward', 'edwin', 'eileen', 'elaina', 'elaine',
  'eleanor', 'elena', 'eli', 'elias', 'elijah', 'elisa', 'elisabeth', 'elise', 'eliza',
  'elizabeth', 'ella', 'ellen', 'ellie', 'elliot', 'elliott', 'ellis', 'elmer', 'eloise', 'elsa',
  'emerson', 'emilia', 'emilio', 'emily', 'emma', 'emmanuel', 'emmett', 'enrique', 'eric',
  'erica', 'erick', 'erik', 'erika', 'erin', 'ernest', 'ernesto', 'esmeralda', 'esteban',
  'esther', 'ethan', 'eugene', 'eva', 'evan', 'evangeline', 'evelyn', 'everett', 'ezra', 'fabian',
  'faith', 'felicia', 'felipe', 'felix', 'fernando', 'fiona', 'floyd', 'forrest', 'frances',
  'francesca', 'francine', 'francis', 'francisco', 'frank', 'frankie', 'franklin', 'fred',
  'freddie', 'frederick', 'fredrick', 'gabriel', 'gabriela', 'gabriella', 'gabrielle', 'gage',
  'gail', 'garrett', 'garry', 'gary', 'gavin', 'gayle', 'gene', 'geneva', 'genevieve', 'geoff',
  'geoffrey', 'george', 'georgia', 'gerald', 'geraldine', 'gerard', 'gerardo', 'gerry', 'gianna',
  'gilbert', 'gillian', 'gina', 'ginger', 'giovanni', 'giselle', 'gladys', 'glen', 'glenda',
  'glenn', 'gloria', 'gordon', 'grace', 'gracie', 'grady', 'graham', 'grant', 'grayson', 'greg',
  'gregg', 'gregory', 'greta', 'gretchen', 'griffin', 'guadalupe', 'guillermo', 'gunnar', 'gus',
  'gustavo', 'guy', 'gwen', 'gwendolyn', 'hailey', 'haley', 'hallie', 'hannah', 'hans', 'harley',
  'harold', 'harper', 'harriet', 'harrison', 'harry', 'harvey', 'hayden', 'hayley', 'hazel',
  'heath', 'heather', 'hector', 'heidi', 'helen', 'helena', 'henry', 'herbert', 'herman',
  'hilary', 'hilda', 'hillary', 'holden', 'holly', 'hope', 'howard', 'hudson', 'hugh', 'hugo',
  'hunter', 'ian', 'iliana', 'india', 'ingrid', 'irene', 'iris', 'irma', 'irving', 'isaac',
  'isabel', 'isabela', 'isabella', 'isabelle', 'isaiah', 'isidro', 'isla', 'israel', 'ivan',
  'ivana', 'ivory', 'ivy', 'jace', 'jack', 'jackie', 'jackson', 'jacob', 'jacqueline', 'jacquelyn',
  'jada', 'jade', 'jaden', 'jaime', 'jake', 'jalen', 'james', 'jamie', 'jan', 'jana', 'jane',
  'janelle', 'janet', 'janice', 'janie', 'janine', 'jared', 'jarod', 'jarrett', 'jarvis',
  'jasmin', 'jasmine', 'jason', 'jasper', 'javier', 'jaxon', 'jay', 'jayce', 'jayden', 'jayla',
  'jaylen', 'jayme', 'jayne', 'jayson', 'jean', 'jeanette', 'jeanine', 'jeanne', 'jeannette',
  'jeannie', 'jed', 'jeff', 'jeffery', 'jeffrey', 'jen', 'jena', 'jenna', 'jennie', 'jennifer',
  'jenny', 'jeremiah', 'jeremy', 'jermaine', 'jerome', 'jerry', 'jess', 'jesse', 'jessica',
  'jessie', 'jesus', 'jill', 'jillian', 'jim', 'jimmie', 'jimmy', 'joan', 'joann', 'joanna',
  'joanne', 'joaquin', 'jocelyn', 'jodi', 'jodie', 'jody', 'joe', 'joel', 'joelle', 'joey',
  'johan', 'johanna', 'john', 'johnathan', 'johnathon', 'johnnie', 'johnny', 'jolene', 'jon',
  'jonah', 'jonas', 'jonathan', 'jonathon', 'joni', 'jordan', 'jordi', 'jordon', 'jorge', 'jose',
  'josef', 'joseph', 'josephine', 'josh', 'joshua', 'josiah', 'josie', 'joy', 'joyce', 'juan',
  'juana', 'juanita', 'judah', 'jude', 'judith', 'judy', 'jules', 'julia', 'julian', 'juliana',
  'julianna', 'julianne', 'julie', 'juliet', 'juliette', 'julio', 'julius', 'june', 'junior',
  'justin', 'justina', 'justine', 'kaden', 'kai', 'kailey', 'kaitlin', 'kaitlyn', 'kaleb',
  'kaley', 'kali', 'kameron', 'kami', 'kara', 'karen', 'kari', 'karin', 'karina', 'karl',
  'karla', 'karli', 'karly', 'kasey', 'kassandra', 'kate', 'katelyn', 'katelynn', 'katerina',
  'katharine', 'katherine', 'kathleen', 'kathryn', 'kathy', 'katie', 'katina', 'katlyn',
  'katrina', 'katy', 'kay', 'kaya', 'kayla', 'kaylee', 'kayleigh', 'kaylie', 'keagan', 'keaton',
  'keegan', 'keenan', 'keira', 'keith', 'kelley', 'kelli', 'kellie', 'kelly', 'kelsey', 'kelsie',
  'kelvin', 'ken', 'kendall', 'kendra', 'kendrick', 'kenna', 'kennedy', 'kenneth', 'kenny',
  'kent', 'kenton', 'kenzie', 'keri', 'kerri', 'kerrie', 'kerry', 'kevin', 'khloe', 'kiana',
  'kiara', 'kieran', 'kierra', 'kiersten', 'kiley', 'kim', 'kimberlee', 'kimberley', 'kimberly',
  'kingston', 'kinsey', 'kinsley', 'kip', 'kira', 'kirby', 'kirk', 'kirsten', 'kirstin', 'kit',
  'kitty', 'klara', 'klaus', 'knox', 'kobe', 'koby', 'kody', 'kohl', 'kolby', 'kole', 'kolton',
  'konnor', 'korbin', 'korey', 'kory', 'kourtney', 'kris', 'krista', 'kristen', 'kristi',
  'kristian', 'kristie', 'kristin', 'kristina', 'kristine', 'kristofer', 'kristopher', 'kristy',
  'kristyn', 'krystal', 'kurt', 'kurtis', 'kyla', 'kyle', 'kylee', 'kyleigh', 'kyler', 'kylie',
  'kyra', 'lacey', 'lachlan', 'lacy', 'ladonna', 'laila', 'lainey', 'lakeisha', 'laken', 'lamar',
  'lamont', 'lana', 'lance', 'landen', 'landon', 'lane', 'laney', 'langston', 'lara', 'larissa',
  'larry', 'lars', 'latasha', 'latisha', 'latonya', 'latoya', 'laura', 'laurel', 'lauren',
  'laurence', 'laurie', 'lauryn', 'lavern', 'laverne', 'lawrence', 'lawson', 'layla', 'layne',
  'layton', 'lea', 'leah', 'leander', 'leandra', 'leandro', 'leann', 'leanna', 'leanne', 'lee',
  'leeann', 'leia', 'leigh', 'leigha', 'leila', 'leilani', 'leland', 'lena', 'lenny', 'lenora',
  'lenore', 'leo', 'leon', 'leona', 'leonard', 'leonardo', 'leonel', 'leonora', 'leroy', 'les',
  'leslee', 'lesley', 'leslie', 'lesly', 'lester', 'leticia', 'letitia', 'levi', 'lewis', 'lexi',
  'lexie', 'lexis', 'lexus', 'lia', 'liam', 'liana', 'libby', 'liberty', 'lidia', 'lila',
  'lilah', 'lilia', 'lilian', 'liliana', 'lillian', 'lillie', 'lilly', 'lily', 'lina', 'lincoln',
  'linda', 'lindsay', 'lindsey', 'lindy', 'linnea', 'linsey', 'linwood', 'lionel', 'lisa',
  'lisabeth', 'lisette', 'lissa', 'liz', 'liza', 'lizbeth', 'lizeth', 'lizette', 'lizzie',
  'lloyd', 'logan', 'lois', 'lola', 'lon', 'london', 'lonnie', 'lora', 'loraine', 'loren',
  'lorena', 'lorene', 'lorenzo', 'loretta', 'lori', 'lorie', 'lorna', 'lorraine', 'lorri',
  'lorrie', 'lottie', 'lou', 'louie', 'louis', 'louisa', 'louise', 'lourdes', 'lowell', 'loyd',
  'luca', 'lucas', 'lucia', 'lucian', 'luciana', 'luciano', 'lucie', 'lucille', 'lucinda',
  'lucy', 'luis', 'luisa', 'luka', 'lukas', 'luke', 'lula', 'luna', 'lupe', 'luther', 'luz',
  'lydia', 'lyla', 'lyle', 'lynda', 'lyndsay', 'lyndsey', 'lynette', 'lynn', 'lynne', 'lynnette',
  'lynsey', 'lyric', 'mabel', 'mable', 'mac', 'macey', 'maci', 'macie', 'mack', 'mackenzie',
  'macy', 'madalyn', 'maddison', 'maddox', 'madeleine', 'madeline', 'madelyn', 'madelynn',
  'madge', 'madison', 'madisyn', 'madonna', 'mae', 'maegan', 'maeve', 'magdalena', 'maggie',
  'magnolia', 'maia', 'maira', 'maison', 'major', 'makayla', 'makenna', 'makenzie', 'malachi',
  'malcolm', 'maleah', 'malia', 'malinda', 'mallory', 'mamie', 'mandi', 'mandy', 'manuel',
  'manuela', 'mara', 'marc', 'marcel', 'marcela', 'marcelino', 'marcella', 'marcelo', 'marci',
  'marcia', 'marcie', 'marco', 'marcos', 'marcus', 'marcy', 'margaret', 'margarita', 'margaux',
  'marge', 'margery', 'margie', 'margo', 'margot', 'margret', 'marguerite', 'mari', 'mariah',
  'marian', 'mariana', 'marianna', 'marianne', 'maribel', 'maricela', 'marie', 'mariel',
  'mariela', 'marietta', 'marigold', 'marilee', 'marilyn', 'marilynn', 'marin', 'marina',
  'mario', 'marion', 'marisa', 'marisol', 'marissa', 'maritza', 'marjorie', 'mark', 'markus',
  'marla', 'marlee', 'marlena', 'marlene', 'marley', 'marlin', 'marlo', 'marlon', 'marna',
  'marni', 'marnie', 'marques', 'marquez', 'marquis', 'marquise', 'marquita', 'marsha',
  'marshall', 'marta', 'martha', 'martin', 'martina', 'martine', 'marty', 'marva', 'marvin',
  'mary', 'maryam', 'maryann', 'maryanne', 'marybeth', 'maryellen', 'maryjane', 'maryjo',
  'marylou', 'mason', 'mateo', 'mathew', 'mathilda', 'matilda', 'matt', 'matteo', 'matthew',
  'matthias', 'mattie', 'maude', 'maura', 'maureen', 'maurice', 'mauricio', 'mauro', 'maverick',
  'mavis', 'max', 'maximiliano', 'maximilian', 'maximo', 'maximus', 'maxine', 'maxwell', 'may',
  'maya', 'mayra', 'mckenna', 'mckenzie', 'meagan', 'meaghan', 'megan', 'meghan', 'meghann',
  'mel', 'melanie', 'melany', 'melba', 'melina', 'melinda', 'melisa', 'melissa', 'melodie',
  'melody', 'melva', 'melvin', 'melvina', 'memphis', 'mercedes', 'mercy', 'meredith', 'merle',
  'merlin', 'merrill', 'merritt', 'merry', 'mervin', 'mia', 'micah', 'michael', 'michaela',
  'micheal', 'michele', 'michell', 'michelle', 'mick', 'mickey', 'miguel', 'mika', 'mikaela',
  'mikayla', 'mike', 'mikel', 'mikhail', 'mila', 'milan', 'milagros', 'mildred', 'miles',
  'miley', 'millard', 'millicent', 'millie', 'milo', 'milton', 'mimi', 'mina', 'minda', 'mindi',
  'mindy', 'minerva', 'minnie', 'mira', 'miracle', 'miranda', 'mireya', 'miriam', 'misti',
  'misty', 'mitch', 'mitchel', 'mitchell', 'mitzi', 'miya', 'mohamed', 'moira', 'moises',
  'mollie', 'molly', 'mona', 'monica', 'monika', 'monique', 'monroe', 'montana', 'monte',
  'montgomery', 'monty', 'morgan', 'moriah', 'morris', 'morton', 'moses', 'moshe', 'muriel',
  'murphy', 'murray', 'mya', 'myah', 'mykala', 'myla', 'myles', 'myra', 'myrna', 'myron',
  'myrtle', 'nadia', 'nadine', 'naima', 'nan', 'nanci', 'nancie', 'nancy', 'nanette', 'nannie',
  'naomi', 'nash', 'natalee', 'natalia', 'natalie', 'nataly', 'natasha', 'nate', 'nathan',
  'nathanael', 'nathaniel', 'nathen', 'neil', 'nelda', 'nell', 'nella', 'nelle', 'nellie',
  'nelly', 'nelson', 'nestor', 'nettie', 'neva', 'nevaeh', 'neville', 'newton', 'nia', 'niall',
  'nicholas', 'nichole', 'nick', 'nicki', 'nickolas', 'nicky', 'nico', 'nicola', 'nicolas',
  'nicole', 'nicolette', 'nigel', 'nikita', 'nikki', 'nikko', 'niko', 'nikola', 'nikolas',
  'nikole', 'nila', 'nilda', 'nina', 'noah', 'noam', 'noble', 'noe', 'noel', 'noelia', 'noelle',
  'noemi', 'nola', 'nolan', 'nona', 'nora', 'norah', 'norbert', 'norberto', 'noreen', 'norma',
  'norman', 'normand', 'norris', 'nova', 'nyah', 'nyla', 'oakley', 'octavia', 'octavio', 'odell',
  'odessa', 'odette', 'odin', 'ofelia', 'ola', 'olen', 'olga', 'olin', 'olive', 'oliver',
  'olivia', 'ollie', 'olympia', 'omari', 'opal', 'ophelia', 'ora', 'oralia', 'orlando', 'orval',
  'orville', 'oscar', 'osvaldo', 'oswald', 'oswaldo', 'otis', 'otto', 'owen', 'pablo', 'paige',
  'paisley', 'palma', 'palmer', 'paloma', 'pam', 'pamala', 'pamela', 'pamella', 'pandora',
  'pansy', 'paola', 'paolo', 'paris', 'parker', 'parris', 'pasquale', 'pat', 'patience',
  'patrica', 'patrice', 'patricia', 'patrick', 'patsy', 'patti', 'pattie', 'patty', 'paul',
  'paula', 'paulette', 'paulina', 'pauline', 'paulo', 'paxton', 'payton', 'pearl', 'pearlie',
  'pedro', 'peggi', 'peggie', 'peggy', 'penelope', 'penni', 'pennie', 'penny', 'percy', 'perla',
  'perry', 'pete', 'peter', 'petra', 'peyton', 'phil', 'philip', 'phillip', 'phillis', 'philomena',
  'phoebe', 'phoenix', 'phyllis', 'pierce', 'pierre', 'piper', 'polly', 'porter', 'portia',
  'precious', 'presley', 'preston', 'prince', 'princess', 'priscilla', 'prudence', 'quentin',
  'quincy', 'quinn', 'quintin', 'quinton', 'rachael', 'racheal', 'rachel', 'rachelle', 'racquel',
  'rae', 'raegan', 'raelyn', 'raelynn', 'rafael', 'rafe', 'raheem', 'raina', 'ralph', 'ramiro',
  'ramon', 'ramona', 'ramsay', 'ramsey', 'randal', 'randall', 'randee', 'randi', 'randolph',
  'randy', 'raphael', 'raquel', 'rashad', 'rashawn', 'raul', 'raven', 'ray', 'raya', 'rayan',
  'raymond', 'raymundo', 'rayna', 'rayne', 'reagan', 'reanna', 'reatha', 'reba', 'rebecca',
  'rebekah', 'reece', 'reed', 'reese', 'regan', 'reggie', 'regina', 'reginald', 'reid', 'reilly',
  'reina', 'remington', 'remo', 'remy', 'rena', 'renae', 'renata', 'renato', 'rene', 'renee',
  'renita', 'reuben', 'rex', 'rey', 'reyes', 'reyna', 'reynaldo', 'rhea', 'rhett', 'rhiannon',
  'rhoda', 'rhonda', 'ricardo', 'rich', 'richard', 'richelle', 'richie', 'rick', 'rickey',
  'ricki', 'rickie', 'ricky', 'rico', 'ridge', 'rigoberto', 'rihanna', 'rilee', 'riley', 'rita',
  'river', 'rob', 'robb', 'robbi', 'robbie', 'robbin', 'robby', 'robbyn', 'robert', 'roberta',
  'roberto', 'robin', 'robyn', 'rocco', 'rochelle', 'rocio', 'rock', 'rocky', 'rod', 'roderick',
  'rodger', 'rodney', 'rodolfo', 'rodrick', 'rodrigo', 'roelio', 'rogelio', 'roger', 'roland',
  'rolanda', 'rolando', 'roldan', 'rolland', 'rollin', 'roma', 'romaine', 'roman', 'romeo',
  'romona', 'ron', 'rona', 'ronald', 'ronalda', 'ronan', 'ronda', 'roni', 'ronna', 'ronni',
  'ronnie', 'ronny', 'roosevelt', 'rory', 'rosa', 'rosalee', 'rosalia', 'rosalie', 'rosalina',
  'rosalind', 'rosalinda', 'rosaline', 'rosalyn', 'rosanna', 'rosanne', 'rosario', 'rosco',
  'roscoe', 'rose', 'roseann', 'roseanna', 'roseanne', 'rosella', 'roselyn', 'rosemarie',
  'rosemary', 'rosetta', 'rosie', 'roslyn', 'ross', 'rowan', 'rowena', 'roxana', 'roxane',
  'roxann', 'roxanna', 'roxanne', 'roxie', 'roxy', 'roy', 'royal', 'royce', 'rozella', 'ruben',
  'rubi', 'rubie', 'ruby', 'rudolf', 'rudolph', 'rudy', 'rufus', 'rupert', 'russ', 'russel',
  'russell', 'rusty', 'ruth', 'ruthann', 'ruthie', 'ryan', 'ryann', 'ryder', 'ryker', 'rylan',
  'ryland', 'rylee', 'ryleigh', 'ryley', 'rylie', 'sabina', 'sabine', 'sable', 'sabra', 'sabrina',
  'sacha', 'sade', 'sadie', 'sage', 'saige', 'sal', 'salina', 'sallie', 'sally', 'salome',
  'salvador', 'salvatore', 'sam', 'samantha', 'samara', 'samatha', 'samira', 'sammie', 'sammy',
  'samson', 'samuel', 'sandra', 'sandi', 'sandie', 'sandra', 'sandy', 'sanford', 'sang',
  'sanjuana', 'sanjuanita', 'santa', 'santana', 'santiago', 'santo', 'santos', 'sapphire',
  'sarai', 'sarina', 'sasha', 'saul', 'savana', 'savanah', 'savanna', 'savannah', 'sawyer',
  'scarlet', 'scarlett', 'scott', 'scottie', 'scotty', 'sean', 'sebastian', 'selah', 'selena',
  'selene', 'selina', 'selma', 'serena', 'sergio', 'seth', 'seymour', 'shae', 'shaina', 'shakira',
  'shana', 'shanae', 'shanda', 'shandi', 'shane', 'shanel', 'shanell', 'shanelle', 'shani',
  'shania', 'shanice', 'shanika', 'shaniqua', 'shanita', 'shanna', 'shannan', 'shannen', 'shannon',
  'shanon', 'shanta', 'shante', 'shantel', 'shantell', 'shantelle', 'shara', 'sharan', 'sharda',
  'sharee', 'sharen', 'shari', 'sharice', 'sharie', 'sharita', 'sharla', 'sharlene', 'sharma',
  'sharmaine', 'sharon', 'sharonda', 'sharri', 'sharron', 'sharyl', 'sharyn', 'shasta', 'shaun',
  'shauna', 'shaunna', 'shavon', 'shavonne', 'shawana', 'shawanda', 'shawna', 'shawn', 'shawnda',
  'shawnee', 'shawnna', 'shawnta', 'shay', 'shayla', 'shaylee', 'shayna', 'shayne', 'shea',
  'sheba', 'sheena', 'sheila', 'sheilah', 'shelba', 'shelbi', 'shelbie', 'shelby', 'sheldon',
  'shelia', 'shella', 'shelley', 'shelli', 'shellie', 'shelly', 'shelton', 'shemeka', 'shemika',
  'shena', 'shenika', 'shenita', 'shenna', 'shera', 'sheree', 'sherell', 'sheri', 'sherice',
  'sheridan', 'sherie', 'sherika', 'sherill', 'sherilyn', 'sherise', 'sherita', 'sherlene',
  'sherley', 'sherly', 'sherlyn', 'sherman', 'sherrell', 'sherri', 'sherrie', 'sherril',
  'sherrill', 'sherron', 'sherry', 'sherryl', 'sherwood', 'sheryl', 'sheryll', 'shiela', 'shila',
  'shiloh', 'shira', 'shirl', 'shirlee', 'shirleen', 'shirlene', 'shirley', 'shirly', 'shizue',
  'shizuko', 'shona', 'shonda', 'shondra', 'shonna', 'shonta', 'shoshana', 'shu', 'shyla',
  'sibyl', 'sid', 'sidney', 'sienna', 'sierra', 'signe', 'sigrid', 'silas', 'silva', 'silvana',
  'silvia', 'sima', 'simeon', 'simon', 'simona', 'simone', 'simonne', 'sina', 'sindy', 'siobhan',
  'sirena', 'siu', 'sixta', 'skye', 'skyla', 'skylar', 'skyler', 'sloan', 'sloane', 'socorro',
  'sofia', 'sol', 'solange', 'soledad', 'solomon', 'somer', 'sommer', 'son', 'sona', 'sondra',
  'song', 'sonia', 'sonja', 'sonny', 'sonya', 'soo', 'sook', 'soon', 'sophia', 'sophie',
  'soraya', 'sparkle', 'spencer', 'spring', 'stacee', 'stacey', 'staci', 'stacia', 'stacie',
  'stacy', 'stan', 'stanford', 'stanley', 'stanton', 'star', 'starla', 'starr', 'stasia',
  'stefan', 'stefani', 'stefania', 'stefanie', 'stefany', 'steffanie', 'stella', 'stepanie',
  'stephaine', 'stephan', 'stephane', 'stephani', 'stephania', 'stephanie', 'stephany', 'stephen',
  'stephenie', 'stephine', 'stephnie', 'sterling', 'steve', 'steven', 'stevie', 'stewart',
  'stormy', 'stuart', 'su', 'suanne', 'sudie', 'sue', 'sueann', 'suellen', 'suk', 'sulema',
  'sumiko', 'summer', 'sun', 'sunday', 'sung', 'sunni', 'sunny', 'sunshine', 'susan', 'susana',
  'susann', 'susanna', 'susannah', 'susanne', 'susie', 'susy', 'suzan', 'suzann', 'suzanna',
  'suzanne', 'suzette', 'suzi', 'suzie', 'suzy', 'svetlana', 'sybil', 'syble', 'sydney',
  'sylvester', 'sylvia', 'sylvie', 'synthia', 'syreeta', 'ta', 'tabatha', 'tabetha', 'tabitha',
  'tad', 'tai', 'taina', 'taisha', 'tajuana', 'takako', 'takisha', 'talia', 'talisha', 'talitha',
  'tam', 'tama', 'tamala', 'tamar', 'tamara', 'tamatha', 'tambra', 'tameika', 'tameka', 'tamekia',
  'tamela', 'tamera', 'tamesha', 'tami', 'tamica', 'tamie', 'tamika', 'tamiko', 'tamisha',
  'tammara', 'tammera', 'tammi', 'tammie', 'tammy', 'tamra', 'tana', 'tandra', 'tandy', 'taneka',
  'tanesha', 'tangela', 'tania', 'tanika', 'tanisha', 'tanja', 'tanna', 'tanner', 'tanya', 'tara',
  'tarah', 'taren', 'tari', 'tarra', 'tarsha', 'taryn', 'tasha', 'tashia', 'tashina', 'tasia',
  'tatiana', 'tatum', 'tatyana', 'taunya', 'tawana', 'tawanda', 'tawanna', 'tawna', 'tawny',
  'tawnya', 'taylor', 'tayna', 'ted', 'teddy', 'teena', 'tegan', 'teisha', 'telma', 'temeka',
  'temika', 'tempie', 'temple', 'tena', 'tenesha', 'tenisha', 'tennie', 'tennille', 'teodora',
  'teodoro', 'teofila', 'tequila', 'tera', 'tereasa', 'terence', 'teresa', 'terese', 'teresia',
  'teresita', 'teressa', 'teri', 'terica', 'terina', 'terisa', 'terra', 'terrance', 'terrell',
  'terrence', 'terresa', 'terri', 'terrie', 'terrilyn', 'terry', 'tesha', 'tess', 'tessa',
  'tessie', 'thad', 'thaddeus', 'thalia', 'thanh', 'thao', 'thea', 'theda', 'thelma', 'theo',
  'theodora', 'theodore', 'theola', 'theresa', 'therese', 'theresia', 'theressa', 'theron',
  'thersa', 'thi', 'thomas', 'thomasena', 'thomasina', 'thomasine', 'thora', 'thresa', 'thu',
  'thurman', 'thuy', 'tia', 'tiana', 'tianna', 'tiara', 'tien', 'tiera', 'tierra', 'tiesha',
  'tifany', 'tiffaney', 'tiffani', 'tiffanie', 'tiffany', 'tiffiny', 'tijuana', 'tilda',
  'tillie', 'tim', 'timika', 'timmy', 'timothy', 'tina', 'tinisha', 'tiny', 'tisa', 'tish',
  'tisha', 'titus', 'tobi', 'tobias', 'tobie', 'toby', 'toccara', 'tod', 'todd', 'toi', 'tom',
  'tomas', 'tomasa', 'tomeka', 'tomi', 'tomika', 'tomiko', 'tommie', 'tommy', 'tommye', 'tomoko',
  'tona', 'tonda', 'tonette', 'toney', 'toni', 'tonia', 'tonie', 'tonisha', 'tonita', 'tonja',
  'tony', 'tonya', 'tora', 'tori', 'torie', 'torri', 'torrie', 'tory', 'tosha', 'toshia',
  'toshiko', 'tova', 'towanda', 'toya', 'tracee', 'tracey', 'traci', 'tracie', 'tracy', 'tran',
  'trang', 'travis', 'treasa', 'treena', 'trena', 'trent', 'trenton', 'tresa', 'tressa',
  'tressie', 'treva', 'trevor', 'trey', 'tricia', 'trina', 'trinh', 'trinidad', 'trinity',
  'trish', 'trisha', 'trista', 'tristan', 'troy', 'trudi', 'trudie', 'trudy', 'trula', 'truman',
  'tu', 'tuan', 'tula', 'tuyet', 'twana', 'twanda', 'twanna', 'twila', 'twyla', 'ty', 'tyesha',
  'tyisha', 'tyler', 'tynisha', 'tyra', 'tyree', 'tyrell', 'tyron', 'tyrone', 'tyson', 'ulrike',
  'ulysses', 'un', 'una', 'ursula', 'usha', 'ute', 'vada', 'val', 'valarie', 'valda', 'valencia',
  'valene', 'valentin', 'valentina', 'valentine', 'valeri', 'valeria', 'valerie', 'valery',
  'vallie', 'valorie', 'valrie', 'van', 'vance', 'vanda', 'vanesa', 'vanessa', 'vanetta',
  'vania', 'vanita', 'vanna', 'vannesa', 'vannessa', 'vashti', 'vasiliki', 'vaughn', 'veda',
  'velda', 'velia', 'vella', 'velma', 'velva', 'velvet', 'vena', 'venessa', 'venetta', 'venice',
  'venita', 'vennie', 'venus', 'veola', 'vera', 'verda', 'verdell', 'verdie', 'verena', 'vergie',
  'verla', 'verlene', 'verlie', 'verline', 'vern', 'verna', 'vernell', 'vernetta', 'vernia',
  'vernice', 'vernie', 'vernita', 'vernon', 'verona', 'veronica', 'veronika', 'veronique',
  'versie', 'vertie', 'vesta', 'veta', 'vi', 'vicenta', 'vicente', 'vickey', 'vicki', 'vickie',
  'vicky', 'victor', 'victoria', 'victorina', 'vida', 'viki', 'vikki', 'vilma', 'vina', 'vince',
  'vincent', 'vincenza', 'vincenzo', 'vinita', 'vinnie', 'viola', 'violet', 'violeta', 'violette',
  'virgen', 'virgie', 'virgil', 'virgilio', 'virgina', 'virginia', 'vita', 'vito', 'viva',
  'vivan', 'vivian', 'viviana', 'vivien', 'vivienne', 'von', 'voncile', 'vonda', 'vonnie', 'wade',
  'wai', 'waldo', 'walker', 'wallace', 'wally', 'walter', 'walton', 'waltraud', 'wan', 'wanda',
  'waneta', 'wanetta', 'wanita', 'ward', 'warner', 'warren', 'wava', 'wayne', 'wei', 'weldon',
  'wen', 'wendell', 'wendi', 'wendie', 'wendolyn', 'wendy', 'wenona', 'werner', 'wes', 'wesley',
  'weston', 'whitley', 'whitney', 'wilber', 'wilbert', 'wilbur', 'wilburn', 'wilda', 'wiley',
  'wilford', 'wilfred', 'wilfredo', 'wilhelmina', 'wilhemina', 'will', 'willa', 'willard',
  'willena', 'willene', 'willetta', 'willette', 'willia', 'william', 'williams', 'willian',
  'willie', 'williemae', 'willis', 'willodean', 'willow', 'willy', 'wilma', 'wilmer', 'wilson',
  'wilton', 'windy', 'winford', 'winfred', 'winifred', 'winnie', 'winnifred', 'winona', 'winston',
  'winter', 'wm', 'wonda', 'woodrow', 'wyatt', 'wynell', 'wynona', 'xavier', 'xenia', 'xiao',
  'xiomara', 'xochitl', 'xuan', 'yadira', 'yaeko', 'yael', 'yahaira', 'yajaira', 'yan', 'yang',
  'yanira', 'yasmin', 'yasmine', 'yasuko', 'yee', 'yelena', 'yen', 'yer', 'yesenia', 'yessenia',
  'yetta', 'yevette', 'yi', 'ying', 'yoko', 'yolanda', 'yolande', 'yolando', 'yolonda', 'yon',
  'yong', 'yoshie', 'yoshiko', 'youlanda', 'young', 'yu', 'yuette', 'yuk', 'yuki', 'yukiko',
  'yuko', 'yulanda', 'yun', 'yung', 'yuonne', 'yuri', 'yuriko', 'yvette', 'yvone', 'yvonne',
  'zachariah', 'zachary', 'zachery', 'zack', 'zackary', 'zada', 'zaida', 'zana', 'zandra', 'zane',
  'zelda', 'zella', 'zelma', 'zena', 'zenaida', 'zenia', 'zenobia', 'zetta', 'zina', 'zita',
  'zoe', 'zofia', 'zoila', 'zola', 'zona', 'zonia', 'zora', 'zoraida', 'zula', 'zulema', 'zulma',
];

const COMMON_FIRST_NAMES = new Set(COMMON_FIRST_NAMES_LIST);

// Sorted longest-first (length >= 3) for prefix matching concatenated personal emails
const SORTED_PREFIX_NAMES = [...COMMON_FIRST_NAMES]
  .filter((n) => n.length >= 3)
  .sort((a, b) => b.length - a.length);

function titleCase(str) {
  if (!str) return '';
  return str.charAt(0).toUpperCase() + str.slice(1).toLowerCase();
}

function hasVowel(str) {
  return /[aeiouy]/i.test(str);
}

function looksLikeBusinessWord(str) {
  const s = str.toLowerCase();
  if (GENERIC_INBOX_WORDS.has(s) || NON_NAME_WORDS.has(s)) return true;
  for (const sub of BUSINESS_SUBSTRINGS) {
    if (s.includes(sub)) return true;
  }
  return false;
}

function isPlausibleFirstNameToken(token) {
  if (!token || !/^[a-z]+$/i.test(token)) return false;
  const s = token.toLowerCase();
  if (s.length < 2 || s.length > 15) return false;
  if (!hasVowel(s)) return false;
  if (/(.)\1{2,}/.test(s)) return false; // e.g. "aaa"
  if (/[bcdfghjklmnpqrstvwxz]{5,}/i.test(s)) return false; // unpronounceable cluster
  if (looksLikeBusinessWord(s)) return false;
  return true;
}

/**
 * Infer greeting / first name from a raw email address.
 * @param {string} rawEmail
 * @returns {{ firstName: string, kind: 'generic' | 'personal' | 'unknown' }}
 */
export function inferRecipientFromEmail(rawEmail) {
  const clean = String(rawEmail || '').trim();
  const atIdx = clean.indexOf('@');
  if (atIdx <= 0) return { firstName: 'there', kind: 'unknown' };

  const rawLocal = clean.slice(0, atIdx).split('+')[0].trim();
  if (!rawLocal) return { firstName: 'there', kind: 'unknown' };

  const lowerLocal = rawLocal.toLowerCase();
  const localNoDigits = lowerLocal.replace(/\d+/g, '');
  const localAlphaOnly = lowerLocal.replace(/[^a-z]/g, '');

  // Split by standard separators (. _ -)
  const rawParts = lowerLocal.split(/[._-]+/).filter(Boolean);
  const alphaParts = rawParts
    .map((p) => p.replace(/\d+/g, ''))
    .filter(Boolean);

  // 1. Generic / role-based inbox -> "Team"
  if (
    GENERIC_INBOX_WORDS.has(lowerLocal) ||
    GENERIC_INBOX_WORDS.has(localNoDigits) ||
    GENERIC_INBOX_WORDS.has(localAlphaOnly)
  ) {
    return { firstName: 'Team', kind: 'generic' };
  }
  if (alphaParts.length > 0 && alphaParts.every((p) => GENERIC_INBOX_WORDS.has(p))) {
    return { firstName: 'Team', kind: 'generic' };
  }
  if (alphaParts.length >= 2 && GENERIC_PREFIX_TOKENS.has(alphaParts[0])) {
    return { firstName: 'Team', kind: 'generic' };
  }

  // 2. Separated tokens (e.g. "john.doe@", "nabeel_iqbal99@", "dr.sarah.jones@")
  if (rawParts.length >= 2) {
    const candidates = [...rawParts];
    while (candidates.length > 1 && HONORIFICS.has(candidates[0].replace(/\d+/g, ''))) {
      candidates.shift();
    }
    const firstRaw = candidates[0] || '';
    // Reject if digits appear inside the first token (e.g. "a1b2.smith")
    if (/^[a-z]+\d*$/i.test(firstRaw)) {
      const firstClean = firstRaw.replace(/\d+$/, '');
      if (isPlausibleFirstNameToken(firstClean)) {
        return { firstName: titleCase(firstClean), kind: 'personal' };
      }
    }
    return { firstName: 'there', kind: 'unknown' };
  }

  // 3. Single token — check camelCase first (e.g. "nabeelHassan@", "JohnDoe@")
  const camelMatch = rawLocal.match(/^([A-Za-z][a-z]{1,14})[A-Z]/);
  if (camelMatch) {
    const cand = camelMatch[1].toLowerCase();
    if (isPlausibleFirstNameToken(cand)) {
      return { firstName: titleCase(cand), kind: 'personal' };
    }
  }

  // 4. Single lowercase token (possibly with trailing digits, e.g. "nabeeliqbal5024@", "nabeelhassan@", "alex@")
  // Reject tokens with digits in the middle (e.g. "xk92z@", "ab12cd@")
  if (!/^[a-z]+\d*$/i.test(lowerLocal)) {
    return { firstName: 'there', kind: 'unknown' };
  }

  const word = lowerLocal.replace(/\d+$/, '');
  if (!word || word.length < 2 || word.length > 28) {
    return { firstName: 'there', kind: 'unknown' };
  }
  if (looksLikeBusinessWord(word)) {
    return { firstName: 'there', kind: 'unknown' };
  }

  // 4a. Exact match in common first names (e.g. "alex@", "nabeel@", "mahnoor@")
  if (COMMON_FIRST_NAMES.has(word)) {
    return { firstName: titleCase(word), kind: 'personal' };
  }

  // 4b. Prefix match for concatenated full name (e.g. "nabeelhassan@", "nabeeliqbal5024@")
  if (word.length >= 5) {
    for (const fn of SORTED_PREFIX_NAMES) {
      if (word.length > fn.length && word.startsWith(fn)) {
        const rest = word.slice(fn.length);
        // Remainder should look like a surname (at least 2 chars with a vowel)
        if (rest.length >= 2 && hasVowel(rest) && !/(.)\1{2,}/.test(rest)) {
          return { firstName: titleCase(fn), kind: 'personal' };
        }
      }
    }
  }

  // 4c. Short, pronounceable single-word handle (e.g. uncommon real first name like "kashif@" or "zoya@")
  // Only accept 3..8 letters with a vowel and reasonable consonant structure
  if (word.length >= 3 && word.length <= 8 && isPlausibleFirstNameToken(word)) {
    // Reject obvious keyboard mashes / non-name consonant endings
    if (!/[bcdfghjklmnpqrstvwxz]{4,}/i.test(word)) {
      return { firstName: titleCase(word), kind: 'personal' };
    }
  }

  return { firstName: 'there', kind: 'unknown' };
}
